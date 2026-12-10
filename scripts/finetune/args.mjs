/**
 * Operator CLI parser. Subcommands are the human surface; runpod-train.mjs is an internal library.
 */

import { CliError } from './errors.mjs';
import { resolveCloudOrder } from './cloud.mjs';

export const COMMANDS = [
  'preflight',
  'launch',
  'status',
  'logs',
  'watch',
  'fetch',
  'publish',
  'promote',
  'teardown',
  'resume',
  'dry-run',
];

const COMMAND_SET = new Set(COMMANDS);

function readVal(argv, index, flag) {
  const val = argv[index];
  if (val === undefined || val.startsWith('--')) {
    throw new CliError('USER', `Missing value for ${flag}. Run: node scripts/finetune/cli.mjs --help`, { step: 'cli' });
  }
  return val;
}

function splitEqualsFlags(argv) {
  return argv.flatMap((arg) => {
    const eq = arg.indexOf('=');
    if (!arg.startsWith('--') || eq < 0) return [arg];
    return [arg.slice(0, eq), arg.slice(eq + 1)];
  });
}

export function parseCliArgs(rawArgv) {
  const argv = splitEqualsFlags(rawArgv);
  let command = null;
  let dataset = 'full';
  let json = false;
  let help = false;
  let dryRun = false;
  let yes = false;
  let restartTrainOnSamePod = false;
  let disableStage2Qat = false;
  let fromCheckpoint = false;
  let exportQ4KS = '1';
  let exportQ3KM = '0';
  let cloud = 'SECURE';
  let gpu = 'NVIDIA GeForce RTX 4090';
  let runId = '';
  let podId = '';
  let stateDir = 'artifacts/models/runs';
  let tail = 80;
  let intervalSec = 15;
  let timeoutSec = 28_800;
  let maxCostUsd = null;

  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--json') json = true;
    else if (arg === '--dry-run') dryRun = true;
    else if (arg === '--yes') yes = true;
    else if (arg === '--restart-train-on-same-pod' || arg === '--restart-train') restartTrainOnSamePod = true;
    else if (arg === '--from-checkpoint') fromCheckpoint = true;
    else if (arg === '--disable-stage2-qat') disableStage2Qat = true;
    else if (arg === '--dataset') dataset = readVal(argv, ++i, '--dataset');
    else if (arg === '--cloud') cloud = readVal(argv, ++i, '--cloud');
    else if (arg === '--gpu') gpu = readVal(argv, ++i, '--gpu');
    else if (arg === '--run-id') runId = readVal(argv, ++i, '--run-id');
    else if (arg === '--pod-id') podId = readVal(argv, ++i, '--pod-id');
    else if (arg === '--state-dir') stateDir = readVal(argv, ++i, '--state-dir');
    else if (arg === '--export-q4-k-s') exportQ4KS = readVal(argv, ++i, '--export-q4-k-s');
    else if (arg === '--export-q3-k-m') exportQ3KM = readVal(argv, ++i, '--export-q3-k-m');
    else if (arg === '--tail') tail = readVal(argv, ++i, '--tail');
    else if (arg === '--interval') intervalSec = readVal(argv, ++i, '--interval');
    else if (arg === '--timeout') timeoutSec = readVal(argv, ++i, '--timeout');
    else if (arg === '--max-cost-usd') maxCostUsd = readVal(argv, ++i, '--max-cost-usd');
    else if (arg === 'help') {
      help = true;
      const next = argv[i + 1];
      if (next && !next.startsWith('--') && COMMAND_SET.has(next)) {
        command = next;
        i += 1;
      }
    } else if (arg.startsWith('--')) {
      throw new CliError('USER', `Unknown option: ${arg}. Run: node scripts/finetune/cli.mjs --help`, { step: 'cli' });
    } else if (!command) {
      command = arg;
    } else {
      rest.push(arg);
    }
  }

  if (rest.length > 0) {
    throw new CliError('USER', `Unexpected argument "${rest[0]}". Commands take flags, not positional paths.`, {
      step: 'cli',
    });
  }

  if (command && !COMMAND_SET.has(command)) {
    throw new CliError(
      'USER',
      `Unknown command "${command}". Expected one of: ${COMMANDS.join(', ')}.`,
      { step: 'cli' },
    );
  }

  if (dataset !== 'pilot' && dataset !== 'full') {
    throw new CliError('USER', `Invalid --dataset "${dataset}". Expected "pilot" or "full".`, { step: 'cli' });
  }
  if (exportQ4KS !== '0' && exportQ4KS !== '1') {
    throw new CliError('USER', `Invalid --export-q4-k-s "${exportQ4KS}". Expected 0 or 1.`, { step: 'cli' });
  }
  if (exportQ3KM !== '0' && exportQ3KM !== '1') {
    throw new CliError('USER', `Invalid --export-q3-k-m "${exportQ3KM}". Expected 0 or 1.`, { step: 'cli' });
  }

  const tailN = Number(tail);
  const intervalN = Number(intervalSec);
  const timeoutN = Number(timeoutSec);
  if (!Number.isInteger(tailN) || tailN < 1 || tailN > 2000) {
    throw new CliError('USER', `Invalid --tail "${tail}". Expected an integer from 1 to 2000.`, { step: 'logs' });
  }
  if (!Number.isFinite(intervalN) || intervalN < 1) {
    throw new CliError('USER', `Invalid --interval "${intervalSec}". Expected seconds >= 1.`, { step: 'watch' });
  }
  if (!Number.isFinite(timeoutN) || timeoutN < 1) {
    throw new CliError('USER', `Invalid --timeout "${timeoutSec}". Expected seconds >= 1.`, { step: 'watch' });
  }
  const maxCostN = maxCostUsd == null ? null : Number(maxCostUsd);
  if (maxCostN != null && (!Number.isFinite(maxCostN) || maxCostN <= 0)) {
    throw new CliError('USER', `Invalid --max-cost-usd "${maxCostUsd}". Expected USD > 0.`, { step: 'watch' });
  }

  if (!help) resolveCloudOrder(cloud);

  return {
    command,
    dataset,
    json,
    help,
    dryRun: dryRun || command === 'dry-run',
    yes,
    restartTrainOnSamePod,
    fromCheckpoint,
    disableStage2Qat,
    exportQ4KS,
    exportQ3KM,
    cloud: 'SECURE',
    gpu,
    runId,
    podId,
    stateDir,
    tail: tailN,
    intervalMs: Math.round(intervalN * 1000),
    timeoutMs: Math.round(timeoutN * 1000),
    maxCostUsd: maxCostN,
  };
}

export const REQUIRED_ENV = [
  'RUNPOD_API_KEY',
  'R2_ENDPOINT',
  'R2_BUCKET',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
];

export const PUBLISH_ENV = ['R2_ENDPOINT', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'];

export function missingEnv(env, keys) {
  return keys.filter((key) => env?.[key] == null || String(env[key]).trim() === '');
}
