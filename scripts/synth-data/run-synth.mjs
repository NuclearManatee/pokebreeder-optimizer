#!/usr/bin/env node
/**
 * PokéBreeder B03a / B03b · Synthetic Dataset Launcher (--cover 5 | --cover 100)
 * Usage:
 *   node scripts/synth-data/run-synth.mjs --cover 5 --verify-only
 *   node scripts/synth-data/run-synth.mjs --cover 100 --wait-offpeak
 */

import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function parseSynthLauncherArgs(argv) {
  let cover = 100;
  let coverSet = false;
  let waitOffPeak = false;
  let allowPeak = false;
  let verifyOnly = false;
  let smokeApi = false;
  let acceptCutLine = false;
  let acceptPartialQuota = false;
  let exportOnly = false;
  let concurrency;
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
    } else if (arg === '--cover') {
      const raw = readVal(++i, '--cover');
      if (raw !== '5' && raw !== '100') {
        throw new Error(`Invalid --cover "${raw}". Expected 5 (pilot) or 100 (full).`);
      }
      cover = Number(raw);
      coverSet = true;
    } else if (arg.startsWith('--cover=')) {
      const raw = arg.slice('--cover='.length);
      if (raw !== '5' && raw !== '100') {
        throw new Error(`Invalid --cover "${raw}". Expected 5 (pilot) or 100 (full).`);
      }
      cover = Number(raw);
      coverSet = true;
    } else if (arg === '--concurrency') {
      const raw = Number(readVal(++i, '--concurrency'));
      if (!Number.isInteger(raw) || raw < 1 || raw > 3) {
        throw new Error(`Invalid --concurrency "${raw}". Expected integer 1, 2, or 3.`);
      }
      concurrency = raw;
    } else if (arg === '--wait-offpeak') {
      waitOffPeak = true;
    } else if (arg === '--allow-peak') {
      allowPeak = true;
    } else if (arg === '--verify-only') {
      verifyOnly = true;
    } else if (arg === '--smoke-api') {
      smokeApi = true;
    } else if (arg === '--accept-cut-line') {
      acceptCutLine = true;
    } else if (arg === '--accept-partial-quota') {
      acceptPartialQuota = true;
    } else if (arg === '--export-only') {
      exportOnly = true;
    } else if (arg === '--resume') {
      // Underlying pipeline automatically resumes from checkpoint.jsonl
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  const mode = cover === 5 ? 'pilot' : 'full';
  return {
    cover,
    coverSet,
    mode,
    waitOffPeak,
    allowPeak,
    verifyOnly,
    smokeApi,
    acceptCutLine,
    acceptPartialQuota,
    exportOnly,
    concurrency,
    help,
  };
}

export function buildSynthCliArgs(parsed) {
  const args = ['--import', './src/ts-resolve-hook.mjs', 'src/pipeline/cli.ts', '--cover', String(parsed.cover)];
  if (parsed.waitOffPeak) args.push('--wait-offpeak');
  if (parsed.allowPeak) args.push('--allow-peak');
  if (parsed.verifyOnly) args.push('--verify-only');
  if (parsed.smokeApi) args.push('--smoke-api');
  if (parsed.acceptCutLine) args.push('--accept-cut-line');
  if (parsed.acceptPartialQuota) args.push('--accept-partial-quota');
  if (parsed.exportOnly) args.push('--export-only');
  if (parsed.concurrency !== undefined) args.push('--concurrency', String(parsed.concurrency));
  return args;
}

function printHelp() {
  console.log(`PokéBreeder Synthetic Dataset Generator Launcher

Usage:
  node scripts/synth-data/run-synth.mjs [options]

Options:
  --cover <5|100>       Dataset coverage percentage: 5 = pilot (5%), 100 = full (100%, default)
  --verify-only         Validate existing artifacts/datasets/{pilot,full} without API calls
  --wait-offpeak        Wait automatically until outside Mon-Fri 11:50-18:05 UTC peak window
  --allow-peak          Bypass UTC off-peak wait (for small/test probes only)
  --smoke-api           Run minimal connectivity probe against deepseek-v4.1-flash, gpt-oss:120b, gemma4
  --accept-cut-line     Allow the documented 4,000-5,000 A + 1,600-2,000 B volume cut-line freeze
  --accept-partial-quota  Explicit human waiver for a partial-but-substantial volume (documented)
  --export-only         Replay checkpoint and export without any API calls
  --concurrency <1..3>  Parallel teacher calls (capped at 3 by domain spec)
  --resume              Resume from existing checkpoint.jsonl (automatic by default)
  -h, --help            Show this help message
`);
}

export function runSynthLauncher(argv, rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')) {
  const parsed = parseSynthLauncherArgs(argv);
  if (parsed.help) {
    printHelp();
    return 0;
  }

  const synthCwd = join(rootDir, 'tools', 'synth');
  const cliArgs = buildSynthCliArgs(parsed);
  console.log(`[synth-data] Running tools/synth (${parsed.cover}% coverage -> mode=${parsed.mode})`);

  const res = spawnSync(process.execPath, cliArgs, {
    cwd: synthCwd,
    stdio: 'inherit',
    encoding: 'utf8',
  });
  return res.status ?? 1;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const code = runSynthLauncher(process.argv.slice(2));
    process.exit(code);
  } catch (err) {
    console.error('[synth-data] ERROR:', err instanceof Error ? err.message : err);
    process.exit(2);
  }
}
