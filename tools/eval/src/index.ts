/**
 * B05 D2 · Public entry point of `@pokebreeder/eval`.
 *
 * The legacy `createRelateNodeStub` import (B05-M5) is gone: every export
 * below is the real Phase B harness — stateless llama-server client,
 * deterministic scorers, gemma4 judge adapter, report builder / Go/No-Go
 * gate, and the per-case runner. The Golden Eval authoring helper (Phase A)
 * stays available through `src/golden-set.ts` and the `golden:*` scripts.
 */
export * from './golden-set.ts';
export * from './llama-client.ts';
export * from './judge-gemma4.ts';
export * from './scorer-deterministic.ts';
export * from './eval-runner.ts';
export * from './report-builder.ts';
export {
  main,
  parseArgs,
  printHelp,
  type CliArgs,
  type ModelConfig,
} from './cli.ts';