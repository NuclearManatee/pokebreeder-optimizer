#!/usr/bin/env node
/**
 * PokéBreeder B04a / B04b · Ephemeral RunPod Training & GGUF Export Orchestrator
 * Usage:
 *   node scripts/finetune/runpod-train.mjs --dataset pilot
 *   node scripts/finetune/runpod-train.mjs --dataset full --export-q3-k-m 1
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_IMAGE = 'runpod/pytorch:2.8.0-py3.11-cuda12.8.1-cudnn-devel-ubuntu22.04';
const DEFAULT_GPU = 'NVIDIA GeForce RTX 4090';

export function loadPinnedRequirements(rootDir) {
  const reqPath = join(rootDir, 'ml', 'requirements-training.txt');
  return readFileSync(reqPath, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
}

const EXTRA_PURE_DEPS = [
  'jmespath',
  'botocore',
  's3transfer',
  'rpds-py',
  'referencing',
  'attrs',
  'jsonschema-specifications',
  'einops',
  'pyyaml',
  'filelock',
  'typing-extensions',
  'regex',
  'tqdm',
  'fsspec',
  'pyarrow',
  'dill',
  'multiprocess',
  'xxhash',
  'pandas',
  'requests',
  'aiohttp',
];

const VALID_STEPS = new Set(['all', 'status', 'launch', 'setup', 'run', 'qualitative', 'pull', 'terminate']);

export function parseFinetuneArgs(argv) {
  let dataset;
  let mode;
  let step = 'all';
  let cloud = 'COMMUNITY';
  let gpu = DEFAULT_GPU;
  let fallbackGpu = false;
  let disableStage2Qat = false;
  let exportQ4KS = '1';
  let exportQ3KM = '0';
  let podId = '';
  let stateFile = join('artifacts', 'models', '.pod-state.json');
  let keepPod = false;
  let help = false;

  const readVal = (idx, flag) => {
    const val = argv[idx];
    if (val === undefined || val.startsWith('--')) {
      throw new Error(`Missing value for ${flag}`);
    }
    return val;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--dataset') {
      dataset = readVal(++i, '--dataset');
    } else if (arg.startsWith('--dataset=')) {
      dataset = arg.slice('--dataset='.length);
    } else if (arg === '--mode') {
      mode = readVal(++i, '--mode');
    } else if (arg.startsWith('--mode=')) {
      mode = arg.slice('--mode='.length);
    } else if (arg === '--step') {
      step = readVal(++i, '--step');
    } else if (arg.startsWith('--step=')) {
      step = arg.slice('--step='.length);
    } else if (arg === '--cloud') {
      cloud = readVal(++i, '--cloud').toUpperCase();
    } else if (arg === '--gpu') {
      gpu = readVal(++i, '--gpu');
    } else if (arg === '--fallback-gpu') {
      fallbackGpu = true;
    } else if (arg === '--disable-stage2-qat') {
      disableStage2Qat = true;
    } else if (arg === '--export-q4-k-s') {
      exportQ4KS = readVal(++i, '--export-q4-k-s');
    } else if (arg === '--export-q3-k-m') {
      exportQ3KM = readVal(++i, '--export-q3-k-m');
    } else if (arg === '--pod-id') {
      podId = readVal(++i, '--pod-id');
    } else if (arg === '--state-file') {
      stateFile = readVal(++i, '--state-file');
    } else if (arg === '--keep-pod') {
      keepPod = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (dataset !== undefined && dataset !== 'pilot' && dataset !== 'full') {
    throw new Error(`Invalid --dataset "${dataset}". Expected "pilot" or "full".`);
  }
  if (mode !== undefined && mode !== 'pilot' && mode !== 'full') {
    throw new Error(`Invalid --mode "${mode}". Expected "pilot" or "full".`);
  }
  if (dataset !== undefined && mode !== undefined && dataset !== mode) {
    throw new Error(`Conflicting --dataset "${dataset}" and --mode "${mode}".`);
  }
  const resolvedDataset = dataset ?? mode ?? 'pilot';

  if (!VALID_STEPS.has(step)) {
    throw new Error(`Invalid --step "${step}". Expected one of: ${Array.from(VALID_STEPS).join(', ')}.`);
  }
  if (cloud !== 'COMMUNITY' && cloud !== 'SECURE') {
    throw new Error(`Invalid --cloud "${cloud}". Expected COMMUNITY or SECURE.`);
  }
  if (exportQ4KS !== '0' && exportQ4KS !== '1') {
    throw new Error(`Invalid --export-q4-k-s "${exportQ4KS}". Expected 0 or 1.`);
  }
  if (exportQ3KM !== '0' && exportQ3KM !== '1') {
    throw new Error(`Invalid --export-q3-k-m "${exportQ3KM}". Expected 0 or 1.`);
  }

  return {
    dataset: resolvedDataset,
    dataDir: `artifacts/datasets/${resolvedDataset}`,
    step,
    cloud,
    gpu,
    fallbackGpu,
    disableStage2Qat,
    exportQ4KS,
    exportQ3KM,
    podId,
    stateFile,
    keepPod,
    help,
  };
}

export function loadEnvLocal(rootDir) {
  const envPath = join(rootDir, '.env.local');
  if (!existsSync(envPath)) {
    throw new Error(`Missing .env.local at ${envPath}`);
  }
  const env = {};
  for (const raw of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const eq = line.indexOf('=');
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if (v && !v.startsWith('"') && !v.startsWith("'") && v.includes(' #')) {
      v = v.split(' #', 1)[0].trim();
    }
    if (v.startsWith('#')) v = '';
    v = v.replace(/^['"]|['"]$/g, '').trim();
    env[k] = v;
  }
  return env;
}

async function runpodGql(apiKey, query, variables = undefined) {
  const body = variables === undefined ? { query } : { query, variables };
  const res = await fetch('https://api.runpod.io/graphql', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'User-Agent': 'pokebreeder-finetune/1.0',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`RunPod HTTP ${res.status}: ${txt}`);
  }
  const json = await res.json();
  if (json.errors) {
    throw new Error(`RunPod GraphQL error: ${JSON.stringify(json.errors)}`);
  }
  return json.data;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function sshBaseArgs() {
  const keyFile = join(homedir(), '.ssh', 'id_ed25519');
  return [
    '-i',
    keyFile,
    '-o',
    'StrictHostKeyChecking=no',
    '-o',
    'UserKnownHostsFile=/dev/null',
    '-o',
    'ConnectTimeout=20',
    '-o',
    'ServerAliveInterval=30',
  ];
}

function runSsh(pod, cmd, opts = {}) {
  const res = spawnSync('ssh', [...sshBaseArgs(), '-p', String(pod.port), `root@${pod.ip}`, cmd], {
    stdio: opts.capture ? 'pipe' : 'inherit',
    encoding: 'utf8',
  });
  if (opts.check !== false && res.status !== 0) {
    throw new Error(`SSH command failed (exit ${res.status}): ${cmd.slice(0, 120)}`);
  }
  return res;
}

function runScp(args) {
  const res = spawnSync('scp', [...sshBaseArgs(), ...args], { stdio: 'inherit', encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`SCP failed (exit ${res.status})`);
  }
}

async function cmdStatus(apiKey) {
  const data = await runpodGql(
    apiKey,
    'query { myself { clientBalance pods { id name desiredStatus costPerHr } networkVolumes { id name size } } }',
  );
  const me = data.myself;
  console.log(
    JSON.stringify(
      {
        balance_usd: me.clientBalance,
        pods: me.pods ?? [],
        network_volumes: me.networkVolumes ?? [],
      },
      null,
      2,
    ),
  );
}

async function cmdLaunch(apiKey, opts, rootDir) {
  const pubKeyPath = join(homedir(), '.ssh', 'id_ed25519.pub');
  if (!existsSync(pubKeyPath)) {
    throw new Error(`Missing SSH public key: ${pubKeyPath}`);
  }
  const pubKey = readFileSync(pubKeyPath, 'utf8').trim();
  const statePath = resolve(rootDir, opts.stateFile);
  mkdirSync(dirname(statePath), { recursive: true });

  const mutation = `
    mutation($input: PodFindAndDeployOnDemandInput!) {
      podFindAndDeployOnDemand(input: $input) {
        id name desiredStatus imageName costPerHr
        machine { gpuDisplayName }
      }
    }
  `;

  const cloudOrder = opts.cloud === 'COMMUNITY' ? ['COMMUNITY', 'SECURE'] : ['SECURE', 'COMMUNITY'];
  const gpus = opts.fallbackGpu
    ? [opts.gpu, ...['NVIDIA GeForce RTX 4090', 'NVIDIA RTX A5000', 'NVIDIA L4'].filter((g) => g !== opts.gpu)]
    : [opts.gpu];

  let pod = null;
  let lastErr = null;
  for (const gpuId of gpus) {
    for (const cloudType of cloudOrder) {
      const input = {
        cloudType,
        gpuCount: 1,
        volumeInGb: 30,
        containerDiskInGb: 30,
        minVcpuCount: 4,
        minMemoryInGb: 16,
        gpuTypeId: gpuId,
        name: `pokebreeder-${opts.dataset}`,
        imageName: DEFAULT_IMAGE,
        ports: '22/tcp',
        volumeMountPath: '/workspace',
        startSsh: true,
        env: [{ key: 'PUBLIC_KEY', value: pubKey }],
      };
      try {
        const res = await runpodGql(apiKey, mutation, { input });
        if (res.podFindAndDeployOnDemand) {
          pod = res.podFindAndDeployOnDemand;
          console.log(`[runpod] Deployed gpu=${gpuId} cloud=${cloudType} id=${pod.id} costPerHr=$${pod.costPerHr}`);
          break;
        }
      } catch (err) {
        lastErr = err;
        console.error(`[runpod] ${gpuId} (${cloudType}) unavailable: ${err.message}`);
      }
    }
    if (pod) break;
  }

  if (!pod) {
    throw new Error(`Failed to deploy On-Demand Pod: ${lastErr?.message ?? 'unknown error'}`);
  }

  writeFileSync(statePath, `${JSON.stringify(pod, null, 2)}\n`, 'utf8');

  const podQuery = `
    query($input: PodFilter!) {
      pod(input: $input) {
        id desiredStatus
        runtime {
          uptimeInSeconds
          ports { ip isIpPublic privatePort publicPort type }
        }
      }
    }
  `;

  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    const pdata = (await runpodGql(apiKey, podQuery, { input: { podId: pod.id } })).pod;
    const ports = pdata?.runtime?.ports ?? [];
    const sshPort = ports.find((p) => p.privatePort === 22 && p.ip && p.publicPort);
    if (sshPort) {
      const state = { id: pod.id, ip: sshPort.ip, port: sshPort.publicPort, costPerHr: pod.costPerHr };
      writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
      console.log(`[runpod] SSH_READY id=${pod.id} host=${sshPort.ip} port=${sshPort.publicPort}`);
      return state;
    }
    console.log(`[runpod] Waiting for runtime/SSH (status=${pdata?.desiredStatus ?? 'unknown'})...`);
    await sleep(5000);
  }
  throw new Error(`Pod ${pod.id} did not expose SSH port within 240s — terminate manually (id=${pod.id})!`);
}

async function cmdTerminate(apiKey, opts, rootDir, explicitPodId = '') {
  const statePath = resolve(rootDir, opts.stateFile);
  let targetId = explicitPodId || opts.podId;
  if (!targetId && existsSync(statePath)) {
    targetId = JSON.parse(readFileSync(statePath, 'utf8')).id ?? '';
  }
  if (!targetId) {
    throw new Error('Pass --pod-id or ensure state file exists to terminate.');
  }

  await runpodGql(
    apiKey,
    'mutation($input: PodTerminateInput!) { podTerminate(input: $input) }',
    { input: { podId: targetId } },
  );
  console.log(`[runpod] Terminated pod id=${targetId}`);
  if (existsSync(statePath)) {
    rmSync(statePath, { force: true });
  }
  await cmdStatus(apiKey);
}

async function cmdSetup(pod, opts, env, rootDir) {
  const requiredDataFiles = [
    `${opts.dataDir}/train.jsonl`,
    `${opts.dataDir}/val.jsonl`,
    `${opts.dataDir}/test.jsonl`,
    `${opts.dataDir}/imatrix-calib.txt`,
  ];
  for (const rel of requiredDataFiles) {
    if (!existsSync(join(rootDir, rel))) {
      throw new Error(`Missing dataset artifact for --dataset ${opts.dataset}: ${rel}`);
    }
  }

  const stageTar = join(rootDir, 'artifacts', 'models', '.stage-bundle.tar.gz');
  const podEnvPath = join(rootDir, 'artifacts', 'models', '.pod-env.local');
  mkdirSync(dirname(stageTar), { recursive: true });

  const tarRes = spawnSync(
    'tar',
    ['--exclude=__pycache__', '--exclude=*.pyc', '-czf', stageTar, 'ml', 'contracts', 'legal', ...requiredDataFiles],
    { cwd: rootDir, stdio: 'inherit', encoding: 'utf8' },
  );
  if (tarRes.status !== 0) {
    throw new Error(`tar packaging failed (exit ${tarRes.status})`);
  }

  let gitSha = '0'.repeat(40);
  try {
    gitSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: rootDir, encoding: 'utf8' }).trim();
  } catch {
    // Fallback to zeroed sha
  }

  const forwardKeys = ['R2_ENDPOINT', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_STAGING_PREFIX', 'HF_TOKEN'];
  const envLines = [];
  for (const key of forwardKeys) {
    if (env[key]) envLines.push(`${key}=${env[key]}`);
  }
  envLines.push(`GIT_SHA=${gitSha}`);
  envLines.push('HF_HUB_ENABLE_HF_TRANSFER=1');
  writeFileSync(podEnvPath, `${envLines.join('\n')}\n`, 'utf8');

  try {
    let sshReady = false;
    for (let attempt = 1; attempt <= 10; attempt++) {
      const probe = runSsh(
        pod,
        'nvidia-smi --query-gpu=name,memory.total --format=csv,noheader && python3 --version',
        { capture: true, check: false },
      );
      if (probe.status === 0) {
        console.log(`[setup] SSH ready: ${probe.stdout.trim().replace(/\r?\n/g, ' | ')}`);
        sshReady = true;
        break;
      }
      console.log(`[setup] Waiting for sshd (attempt ${attempt}/10)...`);
      await sleep(5000);
    }
    if (!sshReady) {
      throw new Error('SSH failed to become ready on Pod.');
    }

    runSsh(pod, 'mkdir -p /workspace/pb');
    runScp(['-P', String(pod.port), stageTar, podEnvPath, `root@${pod.ip}:/workspace/pb/`]);
  } finally {
    rmSync(stageTar, { force: true });
    rmSync(podEnvPath, { force: true });
  }

  const fastPkgs = loadPinnedRequirements(rootDir);
  const pkgsStr = fastPkgs.map((p) => `'${p}'`).join(' ');
  const extraStr = EXTRA_PURE_DEPS.join(' ');
  const setupCmd = [
    'set -e',
    'cd /workspace/pb',
    "echo '[setup] Extracting staged files...'",
    'tar -xzf .stage-bundle.tar.gz && mv .pod-env.local .env.local && rm -f .stage-bundle.tar.gz',
    "echo '[setup] Ensuring cmake via PyPI (skipping apt mirrors)...'",
    'which cmake >/dev/null 2>&1 || pip install -q --no-cache-dir --progress-bar off cmake',
    `python3 -c 'import torch; open("/tmp/keep_torch.txt","w").write(f"torch=={torch.__version__}\\n")'`,
    "echo '[setup] Installing HF + PEFT + TorchAO + R2 deps (keeping preinstalled torch)...'",
    `pip install -q --no-cache-dir --progress-bar off -c /tmp/keep_torch.txt ${pkgsStr} || pip install -q --no-cache-dir --progress-bar off --no-deps ${pkgsStr}`,
    `pip install -q --no-cache-dir --progress-bar off ${extraStr}`,
    "echo '[setup] Verifying CUDA and imports...'",
    `python3 -c 'import torch, transformers, trl, peft, torchao, datasets, boto3, jsonschema, jinja2; assert torch.cuda.is_available(), "CUDA not available on this RunPod host"; print("READY", torch.__version__, "CUDA", torch.cuda.is_available(), "TRANSFORMERS", transformers.__version__, "TORCHAO", torchao.__version__)'`,
  ].join('; ');

  runSsh(pod, setupCmd);
}

function cmdRun(pod, opts) {
  const qatFlag = opts.disableStage2Qat ? ' --disable-stage2-qat' : '';
  const inner = [
    'set -euo pipefail',
    'cd /workspace/pb',
    'export PYTHONUNBUFFERED=1',
    'set -a; source .env.local; set +a',
    `python3 -u ml/01_token_ledger.py --dataset ${opts.dataset} --output artifacts/models/token-ledger.json`,
    `python3 -u ml/02_train_lora_qat.py --dataset ${opts.dataset} --output-dir artifacts/models/merged_bf16 --seed 42${qatFlag}`,
    `bash ml/03_export_gguf.sh --dataset ${opts.dataset} --export-q4-k-s ${opts.exportQ4KS} --export-q3-k-m ${opts.exportQ3KM}`,
  ].join('; ');
  // Persist the full log on the pod (survives an SSH drop) while still streaming locally.
  // `cd` must happen before `tee` so the log lands in /workspace/pb/artifacts/models/run.log.
  const remoteCmd = `cd /workspace/pb; mkdir -p artifacts/models; set -o pipefail; ( ${inner} ) 2>&1 | tee -a artifacts/models/run.log`;
  runSsh(pod, remoteCmd);
}

function cmdQualitative(pod) {
  const py = `
import json, subprocess
from pathlib import Path

prompts = json.loads(Path("contracts/prompts.json").read_text(encoding="utf-8"))
report = json.loads(Path("artifacts/models/training-report.json").read_text(encoding="utf-8"))
tuned_q4km = next(a["filename"] for a in report["artifacts"] if a["quant"] == "Q4_K_M")
models = {
    "brain_plus_q4_k_m": f"artifacts/models/{tuned_q4km}",
    "silly_brain_base": "artifacts/models/qwen3.5-0.8b-base.q4_k_m.gguf",
}
probes = [
    ("task_a_direct", "dsl", "How do I breed Dragon Dance onto Squirtle?"),
    ("task_a_negation", "dsl", "How do I get Fake Out on Pichu without trade evolutions or Ditto?"),
    ("task_a_abstain", "dsl", "What EV spread and 5IV Destiny Knot setup should Dragonite run in VGC?"),
    ("task_b_ok", "prose", "How do I breed Dragon Dance onto Squirtle?\\n\\n<SOLVER_RESULT nonce=\\"a1b2c3\\">\\nINTENT: breeding_plan\\nSTATUS: ok\\nTOTAL_SOLUTIONS: 14 (showing best 1; remaining 13 available in Eyes)\\nACTIVE_CONSTRAINTS: allow_mirror_herb=false, allow_ditto=true, forbid_trade=false, forbid_evo_items=false\\nBEST_OPTION [1-hop, level-up]:\\n  STEP 1 (Donor): Male Horsea (learns Dragon Dance at lv 30)\\n  STEP 2 (Final Breed): Male Horsea + Female Squirtle [Egg Group: Water 1] -> Egg: Squirtle (Dragon Dance)\\nNOTES:\\n  - Hatch time: ~5,120 steps (~2,560 steps with a Flame Body / Magma Armor / Steam Engine Pokemon in party).\\n</SOLVER_RESULT>"),
]

out = {}
for mname, mpath in models.items():
    out[mname] = {}
    for pid, task, u in probes:
        sys_p = prompts["tasks"][task]["system_prompt"]
        prompt = f"<|im_start|>system\\n{sys_p}<|im_end|>\\n<|im_start|>user\\n{u}<|im_end|>\\n<|im_start|>assistant\\n<think>\\n\\n</think>\\n\\n"
        cmd = [
            "/tmp/llama.cpp/build/bin/llama-completion", "-m", mpath, "-p", prompt,
            "--no-display-prompt", "--no-conversation",
            "-n", "96" if task == "dsl" else "160",
            "--temp", "0", "--top-p", "1.0",
            "--repeat-penalty", "1.0" if task == "dsl" else "1.05",
            "-ctk", "q8_0", "-ctv", "q8_0", "-c", "768",
        ]
        if task == "dsl":
            cmd.extend(["--grammar-file", "contracts/dsl.gbnf"])
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        out[mname][pid] = {"rc": p.returncode, "stdout": p.stdout.strip()}

Path("artifacts/models/qualitative-compare.json").write_text(json.dumps(out, indent=2) + "\\n", encoding="utf-8")
print(json.dumps(out, indent=2))
`.trim();

  runSsh(pod, `cd /workspace/pb && python3 - <<'PY'\n${py}\nPY`);
}

function cmdPull(pod, rootDir, { required = true } = {}) {
  const outDir = join(rootDir, 'artifacts', 'models');
  mkdirSync(outDir, { recursive: true });
  const mandatory = new Set(['token-ledger.json', 'train-metadata.json', 'training-report.json']);
  const missing = [];
  for (const fname of [
    'token-ledger.json',
    'train-metadata.json',
    'smoke-results.json',
    'training-report.json',
    'qualitative-compare.json',
    'run.log',
  ]) {
    const res = spawnSync(
      'scp',
      [...sshBaseArgs(), '-P', String(pod.port), `root@${pod.ip}:/workspace/pb/artifacts/models/${fname}`, join(outDir, fname)],
      { stdio: 'inherit', encoding: 'utf8' },
    );
    const ok = res.status === 0;
    console.log(`[pull] ${fname}: ${ok ? 'OK' : 'MISSING'}`);
    if (!ok && mandatory.has(fname)) missing.push(fname);
  }
  if (required && missing.length > 0) {
    throw new Error(`Mandatory artifact(s) missing from pod: ${missing.join(', ')}`);
  }
}

function printHelp() {
  console.log(`PokéBreeder Ephemeral RunPod Training & GGUF Export Orchestrator

Usage:
  node scripts/finetune/runpod-train.mjs [options]

Options:
  --dataset <pilot|full>     Dataset folder under artifacts/datasets/ (default: pilot)
  --step <step>              all | status | launch | setup | run | qualitative | pull | terminate (default: all)
  --cloud <COMMUNITY|SECURE> RunPod cloud tier preference (default: COMMUNITY)
  --gpu <gpuTypeId>          RunPod GPU type (default: "NVIDIA GeForce RTX 4090")
  --fallback-gpu             Fall back to RTX A5000 / L4 if RTX 4090 is unavailable
  --disable-stage2-qat       Skip TorchAO Stage 2 QAT (direct Stage 1 BF16 merge)
  --export-q4-k-s <0|1>      Export Q4_K_S alongside mandatory Q4_K_M (default: 1)
  --export-q3-k-m <0|1>      Export experimental iOS Q3_K_M (default: 0)
  --keep-pod                 Do not auto-terminate Pod after --step all (debugging only)
  --pod-id <id>              Explicit Pod ID for --step terminate
  --state-file <path>        Pod connection JSON state file (default: artifacts/models/.pod-state.json)
  -h, --help                 Show this help message
`);
}

export async function runFinetuneCli(argv, rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')) {
  const opts = parseFinetuneArgs(argv);
  if (opts.help) {
    printHelp();
    return 0;
  }

  const env = loadEnvLocal(rootDir);
  const apiKey = env.RUNPOD_API_KEY;
  if (!apiKey) {
    throw new Error('RUNPOD_API_KEY is missing from .env.local');
  }

  if (opts.step === 'status') {
    await cmdStatus(apiKey);
    return 0;
  }

  if (opts.step === 'terminate') {
    await cmdTerminate(apiKey, opts, rootDir);
    return 0;
  }

  if (opts.step === 'launch') {
    await cmdLaunch(apiKey, opts, rootDir);
    return 0;
  }

  const statePath = resolve(rootDir, opts.stateFile);
  if (opts.step !== 'all') {
    if (!existsSync(statePath)) {
      throw new Error(`Missing state file ${statePath}. Run --step launch first or use --step all.`);
    }
    const pod = JSON.parse(readFileSync(statePath, 'utf8'));
    if (opts.step === 'setup') await cmdSetup(pod, opts, env, rootDir);
    else if (opts.step === 'run') cmdRun(pod, opts);
    else if (opts.step === 'qualitative') cmdQualitative(pod);
    else if (opts.step === 'pull') cmdPull(pod, rootDir);
    return 0;
  }

  // Full orchestrated run with guaranteed Pod termination in finally
  let pod = null;
  try {
    pod = await cmdLaunch(apiKey, opts, rootDir);
    await cmdSetup(pod, opts, env, rootDir);
    cmdRun(pod, opts);
    cmdQualitative(pod);
    cmdPull(pod, rootDir);
    return 0;
  } finally {
    if (pod?.id) {
      // Best-effort: recover logs / diagnostics before the pod disappears.
      try {
        cmdPull(pod, rootDir, { required: false });
      } catch (pullErr) {
        console.error(`[runpod] Best-effort log pull failed:`, pullErr);
      }
      if (!opts.keepPod) {
        try {
          await cmdTerminate(apiKey, opts, rootDir, pod.id);
        } catch (termErr) {
          console.error(`[runpod] CRITICAL: Failed auto-terminating pod ${pod.id}:`, termErr);
          console.error(`[runpod] Terminate immediately in RunPod console or run: node scripts/finetune/runpod-train.mjs --step terminate --pod-id ${pod.id}`);
        }
      }
    }
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runFinetuneCli(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error('[finetune] FATAL:', err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
