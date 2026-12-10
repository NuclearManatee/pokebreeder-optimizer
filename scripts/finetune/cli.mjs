#!/usr/bin/env node
/**
 * B04b operator entry point.
 * Runbook: scripts/finetune/INSTRUCTION.md
 *   node scripts/finetune/cli.mjs --help
 *   node scripts/finetune/cli.mjs dry-run --dataset full
 */

import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseCliArgs } from './args.mjs';
import { buildDefaultDeps } from './deps.mjs';
import { CliError, EXIT } from './errors.mjs';
import { printHelp } from './help.mjs';
import { collectSecrets, createLogger } from './log.mjs';
import { execute } from './pipeline.mjs';
import { loadEnvLocal, setOutputSink } from './runpod-train.mjs';
import { createFileStore } from './state.mjs';

const ENV_KEYS = [
  'RUNPOD_API_KEY',
  'R2_ENDPOINT',
  'R2_BUCKET',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_STAGING_PREFIX',
  'HF_TOKEN',
];

export function legacySink(logger) {
  const forward = (level) => (msg) => {
    const text = String(msg);
    const tag = /^\[(\w+)\]\s*/.exec(text);
    logger[level](tag ? tag[1] : 'runpod', tag ? text.slice(tag[0].length) : text);
  };
  return { info: forward('info'), error: forward('error') };
}

export function loadOperatorEnv(rootDir) {
  const fileEnv = existsSync(join(rootDir, '.env.local')) ? loadEnvLocal(rootDir) : {};
  const env = { ...fileEnv };
  for (const key of ENV_KEYS) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

export async function main(argv, overrides = {}) {
  const jsonMode = argv.includes('--json');
  let args;
  try {
    args = parseCliArgs(argv);
  } catch (err) {
    const log = overrides.logger ?? createLogger({ json: jsonMode });
    const cliErr = err instanceof CliError ? err : new CliError('USER', err.message, { step: 'cli' });
    log.error(cliErr.step, cliErr.message, { code: cliErr.code, category: cliErr.category });
    return cliErr.exitCode;
  }
  if (args.help) {
    printHelp(args.command, overrides.writeHelp);
    return EXIT.OK;
  }
  if (!args.command) {
    const log = overrides.logger ?? createLogger({ json: args.json });
    log.error('cli', 'Missing command. Run: node scripts/finetune/cli.mjs --help', { code: 'USER', category: 'user' });
    return EXIT.USER;
  }

  const rootDir = overrides.rootDir ?? resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const env = overrides.env ?? loadOperatorEnv(rootDir);
  const logger = overrides.logger ?? createLogger({ json: args.json, secrets: collectSecrets(env) });
  setOutputSink(legacySink(logger));
  const store = overrides.store ?? createFileStore(resolve(rootDir, args.stateDir));
  const deps = overrides.deps ?? buildDefaultDeps({ env, rootDir, apiKey: env.RUNPOD_API_KEY });
  try {
    const result = await execute(args.command, {
      args,
      env,
      rootDir,
      logger,
      store,
      deps,
      dryRun: args.dryRun,
      now: overrides.now ?? (() => new Date()),
      minGgufBytes: overrides.minGgufBytes,
      maxTicks: overrides.maxTicks,
    });
    return result.code ?? EXIT.OK;
  } catch (err) {
    const cliErr = err instanceof CliError ? err : new CliError('INTERNAL', err?.message ?? String(err), { step: args.command });
    logger.error(cliErr.step ?? args.command, cliErr.message, { code: cliErr.code, category: cliErr.category });
    return cliErr.exitCode ?? EXIT.INTERNAL;
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  process.on('SIGINT', () => {
    const log = createLogger({ json: process.argv.includes('--json') });
    log.warn(
      'cli',
      'Interrupted. The pod was not terminated. Resume: node scripts/finetune/cli.mjs resume   Teardown: node scripts/finetune/cli.mjs teardown --yes',
      { code: 'INTERRUPTED' },
    );
    process.exit(130);
  });
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      const ts = new Date().toISOString();
      console.error(`${ts} ERROR cli run_id=- ${err instanceof Error ? err.message : err}`);
      process.exitCode = 4;
    });
}
