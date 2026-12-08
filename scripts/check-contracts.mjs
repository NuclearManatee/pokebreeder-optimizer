import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

/**
 * Validates contracts/ SSOT artifacts when populated (B02+).
 * On the B00 scaffold (empty contracts/schemas/), exits cleanly with ok: true.
 */
export function runContractsCheck(rootDir = process.cwd()) {
  const errors = [];
  const contractsDir = join(rootDir, 'contracts');
  const schemasDir = join(contractsDir, 'schemas');

  if (!existsSync(contractsDir) || !existsSync(schemasDir)) {
    errors.push('Missing contracts/ or contracts/schemas/ directory.');
    return { ok: false, errors, checkedSchemas: 0 };
  }

  const schemaFiles = readdirSync(schemasDir).filter((f) => f.endsWith('.json'));
  for (const file of schemaFiles) {
    const fullPath = join(schemasDir, file);
    try {
      JSON.parse(readFileSync(fullPath, 'utf8'));
    } catch (err) {
      errors.push(`Invalid JSON in contracts/schemas/${file}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const gbnfPath = join(contractsDir, 'dsl.gbnf');
  const promptsPath = join(contractsDir, 'prompts.json');
  if (existsSync(gbnfPath) && existsSync(promptsPath)) {
    try {
      const gbnfBytes = readFileSync(gbnfPath);
      const sha256 = createHash('sha256').update(gbnfBytes).digest('hex');
      const prompts = JSON.parse(readFileSync(promptsPath, 'utf8'));
      if (prompts.dsl_gbnf_sha256 && prompts.dsl_gbnf_sha256 !== sha256) {
        errors.push(`contracts/prompts.json dsl_gbnf_sha256 mismatch: expected ${sha256}, got ${prompts.dsl_gbnf_sha256}`);
      }
      if (prompts.contract_version && !/^dsl-v1-[0-9a-f]{12}$/.test(prompts.contract_version)) {
        errors.push(`Invalid contract_version format in contracts/prompts.json: ${prompts.contract_version}`);
      }
    } catch (err) {
      errors.push(`Failed validating contracts/prompts.json: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { ok: errors.length === 0, errors, checkedSchemas: schemaFiles.length };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = runContractsCheck(process.cwd());
  if (!result.ok) {
    console.error('[contracts:check] FAILED:');
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(`[contracts:check] OK (${result.checkedSchemas} schema(s) validated).`);
}
