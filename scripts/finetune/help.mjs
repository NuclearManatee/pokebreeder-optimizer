/**
 * Per-command help. The long copy-paste runbook is scripts/finetune/INSTRUCTION.md.
 */

import { COMMANDS } from './args.mjs';

const EXAMPLES = {
  preflight: 'node scripts/finetune/cli.mjs preflight --dataset full',
  launch: 'node scripts/finetune/cli.mjs launch --dataset full',
  status: 'node scripts/finetune/cli.mjs status',
  logs: 'node scripts/finetune/cli.mjs logs --tail 80',
  watch: 'node scripts/finetune/cli.mjs watch --interval 15 --timeout 28800',
  fetch: 'node scripts/finetune/cli.mjs fetch --dataset full',
  publish: 'node scripts/finetune/cli.mjs publish --dataset full',
  promote: 'node scripts/finetune/cli.mjs promote --dataset full',
  teardown: 'node scripts/finetune/cli.mjs teardown --yes',
  resume: 'node scripts/finetune/cli.mjs resume --dataset full',
  'dry-run': 'node scripts/finetune/cli.mjs dry-run --dataset full',
};

const BLURBS = {
  preflight:
    'Check Node, .env.local keys, the SSH public key, dataset files, and contract_version. Does not call RunPod and does not spend money.',
  launch:
    'Deploy one Secure Cloud / On-Demand RTX 4090 pod, copy the bundle, and start training detached. If this run already has a pod, reattaches instead of deploying. Never tries Community Cloud.',
  status: 'Print local run phase plus RunPod pods and network volumes. Does not deploy or terminate.',
  logs: 'Print the remote run.log tail (or from the saved checkpoint offset with --from-checkpoint). Secrets are redacted.',
  watch:
    'Poll the pod until training-report.json appears or the job dies. Ctrl+C leaves the pod running so you can resume. It does not terminate.',
  fetch:
    'Download GGUFs and training-report.json into artifacts/models, resuming any .part file from its byte offset, then SHA-256 verify against the report. Does not upload.',
  publish:
    'Upload to R2 staging only after local SHA-256 verification. Refuses with NOT_VERIFIED otherwise. Does not git-add weights.',
  promote:
    'Promote artifacts/models/training-report.json (full runs only) into the tracked docs/reports/training-report-final.json, verify the legal/MODIFICATIONS.md provenance record, and reconcile the staged artifact list.',
  teardown:
    'Terminate the pod (never Stop). Safe to run twice. Before fetch/publish, requires --yes because the pod may hold the only copy of the weights.',
  resume:
    'Reattach to the existing pod and .part/checkpoint offsets. Does not launch a second pod. A dead training job is not restarted unless you pass --restart-train-on-same-pod (a full retrain on the same pod, not a mid-epoch resume).',
  'dry-run':
    'Print the B04b plan and run local preflight checks. Does not call RunPod or R2.',
};

const ENV_LINES = [
  '  RUNPOD_API_KEY          RunPod API key (launch, status, logs, watch, fetch, resume, teardown)',
  '  R2_ENDPOINT             Cloudflare R2 S3 endpoint (preflight, publish)',
  '  R2_BUCKET               R2 bucket name',
  '  R2_ACCESS_KEY_ID        bucket-scoped access key',
  '  R2_SECRET_ACCESS_KEY    bucket-scoped secret',
  '  R2_STAGING_PREFIX       optional, default staging',
  '  HF_TOKEN                optional, forwarded to the pod for the base-model download',
].join('\n');

function commandHelp(command) {
  return `PokéBreeder B04b · ${command}

${BLURBS[command]}

Usage:
  ${EXAMPLES[command]}
  node scripts/finetune/cli.mjs ${command} --help

Required env (validated up front; values are never printed):
${ENV_LINES}

Notes:
  Cloud policy is Secure Cloud / On-Demand only. --cloud COMMUNITY is rejected before any API call.
  State file: artifacts/models/runs/<run_id>.json (gitignored). Keyed by run_id.
  Weights stay in gitignored artifacts/models. Publish runs only after fetch verifies SHA-256.
  Error names: USER(1) ENV(2) EXTERNAL(3) INTERNAL(4) POD_ACTIVE(10) NOT_VERIFIED(11) STATE(12) INTERRUPTED(130).

Runbook: scripts/finetune/INSTRUCTION.md
`;
}

export function printHelp(command, write = console.log) {
  if (command) {
    write(commandHelp(command));
    return;
  }
  const lines = COMMANDS.map((name) => `  ${name.padEnd(12)} ${BLURBS[name]}`);
  write(`PokéBreeder B04b · RunPod finetune operator

Usage:
  node scripts/finetune/cli.mjs <command> [options]
  node scripts/finetune/cli.mjs <command> --help
  npm.cmd run finetune -- <command> [options]

Commands:
${lines.join('\n')}

Copy-paste (full B04b, no Community Cloud, verify before R2):
  node scripts/finetune/cli.mjs dry-run --dataset full
  node scripts/finetune/cli.mjs preflight --dataset full
  node scripts/finetune/cli.mjs launch --dataset full --export-q4-k-s 1 --export-q3-k-m 1
  node scripts/finetune/cli.mjs watch
  node scripts/finetune/cli.mjs fetch
  node scripts/finetune/cli.mjs publish
  node scripts/finetune/cli.mjs promote
  node scripts/finetune/cli.mjs teardown
  node scripts/finetune/cli.mjs status

Global options:
  --dataset <pilot|full>     default full
  --json                     JSON lines: ts, level, step, run_id, msg
  --dry-run                  plan only; no RunPod or R2 calls
  --run-id <id>              reattach a specific state file
  --pod-id <id>              adopt an existing pod (resume/teardown)
  --state-dir <path>         default artifacts/models/runs
  --gpu <gpuTypeId>          default "NVIDIA GeForce RTX 4090"
  --export-q4-k-s <0|1>      default 1
  --export-q3-k-m <0|1>      default 0 (opt in for conditional iOS Q3_K_M)
  --disable-stage2-qat       skip the TorchAO Stage 2 attempt
  --yes                      confirm teardown before local verification
  --restart-train-on-same-pod  resume may start training again after a dead job (alias: --restart-train)
  --tail <n>                 logs: last n lines (1-2000, default 80)
  --from-checkpoint          logs: continue from the saved run.log offset
  --interval <seconds>       watch poll interval (default 15)
  --timeout <seconds>        watch deadline (default 28800)
  --max-cost-usd <usd>       watch aborts (pod left running) once elapsed * costPerHr reaches this cap
  -h, --help                 this help, or the command's help

Env vars (put them in .env.local; never commit it):
${ENV_LINES}

Error codes:
  0   success
  1   USER           bad arguments
  2   ENV            missing env, dataset, or SSH key
  3   EXTERNAL       RunPod, R2, or network failed after retries
  4   INTERNAL       unexpected bug
  10  POD_ACTIVE     another pod is active; a second launch was refused
  11  NOT_VERIFIED   publish blocked until local SHA-256 verification
  12  STATE          corrupt state or run_id mismatch
  130 INTERRUPTED    Ctrl+C; the pod is left running on purpose

Runbook: scripts/finetune/INSTRUCTION.md
`);
}
