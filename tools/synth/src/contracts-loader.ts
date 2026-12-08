import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface PromptsContract {
  schema_version: string;
  contract_version: string;
  dsl_gbnf_path: string;
  dsl_gbnf_sha256: string;
  model_family: string;
  chat_template: {
    enable_thinking: boolean;
    disable_prompt_cache: boolean;
    assistant_prefix: string;
    stop_sequences: string[];
  };
  settings_defaults: {
    allow_mirror_herb: boolean;
    allow_ditto: boolean;
    forbid_trade: boolean;
    forbid_evo_items: boolean;
    max_hops: 1 | 2 | 3;
  };
  tasks: {
    dsl: {
      system_prompt: string;
      use_gbnf: boolean;
      temperature: number;
      top_p: number;
      repeat_penalty: number;
      max_tokens: number;
    };
    prose: {
      system_prompt: string;
      use_gbnf: boolean;
      temperature: number;
      top_p: number;
      repeat_penalty: number;
      max_tokens: number;
      result_wrapper_tag: string;
      nonce_pattern: string;
      target_token_range: { min: number; max: number };
    };
  };
}

export interface GoldenEvalEntry {
  id: string;
  category: string;
  expected_intent: string;
  user_query: string;
  gold_dsl: string;
  gold_ir: {
    intent: string;
    entities: Record<string, unknown>;
  };
}

export interface LoadedContracts {
  rootDir: string;
  prompts: PromptsContract;
  dslGbnfText: string;
  datasetRowSchema: Record<string, unknown>;
  goldenEval: GoldenEvalEntry[] | null;
}

export function resolveRepoRoot(startDir: string = process.cwd()): string {
  let cur = startDir;
  for (let i = 0; i < 6; i++) {
    if (
      existsSync(join(cur, 'contracts', 'prompts.json')) &&
      existsSync(join(cur, 'data', 'pokedex.rl')) &&
      existsSync(join(cur, 'packages', 'core'))
    ) {
      return cur;
    }
    const parent = resolve(cur, '..');
    if (parent === cur) break;
    cur = parent;
  }
  throw new Error(`Cannot locate repository root from "${startDir}".`);
}

/**
 * Loads `.env.local` key-value pairs into `process.env` if not already set.
 */
export function loadEnvLocal(rootDir: string): void {
  const envPath = join(rootDir, '.env.local');
  if (!existsSync(envPath)) return;
  const lines = readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

export function loadContracts(rootDir: string = resolveRepoRoot()): LoadedContracts {
  const promptsPath = join(rootDir, 'contracts', 'prompts.json');
  const gbnfPath = join(rootDir, 'contracts', 'dsl.gbnf');
  const schemaPath = join(rootDir, 'contracts', 'schemas', 'dataset-row.schema.json');
  const goldenPath = join(rootDir, 'contracts', 'golden-eval.jsonl');

  const prompts = JSON.parse(readFileSync(promptsPath, 'utf8')) as PromptsContract;
  const dslGbnfText = readFileSync(gbnfPath, 'utf8');
  const datasetRowSchema = JSON.parse(readFileSync(schemaPath, 'utf8')) as Record<string, unknown>;

  let goldenEval: GoldenEvalEntry[] | null = null;
  if (existsSync(goldenPath)) {
    const lines = readFileSync(goldenPath, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    goldenEval = lines.map((line) => JSON.parse(line) as GoldenEvalEntry);
  }

  return {
    rootDir,
    prompts,
    dslGbnfText,
    datasetRowSchema,
    goldenEval,
  };
}
