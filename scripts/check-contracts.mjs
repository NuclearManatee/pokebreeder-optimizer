import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';

const EXPECTED_SCHEMAS = [
  'prompts.schema.json',
  'dataset-row.schema.json',
  'golden-eval.schema.json',
  'training-report.schema.json',
  'eval-report.schema.json',
  'manifest.schema.json',
];

const ISO_DATE_TIME_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function isValidUri(value) {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

export function createContractsAjv() {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  ajv.addFormat('date-time', {
    type: 'string',
    validate: (s) => ISO_DATE_TIME_RE.test(s) && !Number.isNaN(Date.parse(s)),
  });
  ajv.addFormat('uri', {
    type: 'string',
    validate: isValidUri,
  });
  return ajv;
}

/**
 * Deterministic offline GBNF parser checking LHS definitions, balanced literals/parens/classes,
 * absence of unsupported `{m,n}` quantifiers, and zero undefined RHS non-terminals.
 * @param {string} gbnfText
 */
export function validateGbnfSyntax(gbnfText) {
  const errors = [];
  if (gbnfText.includes('\r\n')) {
    errors.push('contracts/dsl.gbnf must use LF line endings (no CRLF).');
  }

  const lines = gbnfText.split('\n');
  const definitions = new Map();
  let currentRule = null;

  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx];
    const lineNum = idx + 1;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const lhsMatch = /^([a-z][a-z0-9-]*)\s*::=\s*(.*)$/.exec(trimmed);
    if (lhsMatch) {
      const ruleName = lhsMatch[1];
      if (definitions.has(ruleName)) {
        errors.push(`Duplicate GBNF rule "${ruleName}" at line ${lineNum}`);
      }
      currentRule = ruleName;
      definitions.set(ruleName, [{ lineNum, expr: lhsMatch[2] }]);
    } else if (currentRule) {
      definitions.get(currentRule).push({ lineNum, expr: trimmed });
    } else {
      errors.push(`Unexpected content outside GBNF rule at line ${lineNum}: ${trimmed}`);
    }
  }

  if (!definitions.has('root')) {
    errors.push('GBNF grammar is missing required "root" rule.');
  }

  for (const [ruleName, segments] of definitions.entries()) {
    if (segments.length > 1 && segments[0].expr.trim() === '') {
      errors.push(
        `GBNF rule "${ruleName}" cannot start with a newline immediately after "::=" in llama.cpp; wrap multi-line bodies in "( ... )".`
      );
    }
    const body = segments.map((s) => s.expr).join(' ');
    let i = 0;
    let parenDepth = 0;
    const refs = [];

    while (i < body.length) {
      const ch = body[i];
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      if (ch === '#') {
        break;
      }
      if (ch === '"') {
        i++;
        let closed = false;
        while (i < body.length) {
          if (body[i] === '\\') {
            i += 2;
            continue;
          }
          if (body[i] === '"') {
            closed = true;
            i++;
            break;
          }
          i++;
        }
        if (!closed) {
          errors.push(`Unterminated string literal in rule "${ruleName}".`);
        }
        continue;
      }
      if (ch === '[') {
        i++;
        let closed = false;
        while (i < body.length) {
          if (body[i] === '\\') {
            i += 2;
            continue;
          }
          if (body[i] === ']') {
            closed = true;
            i++;
            break;
          }
          i++;
        }
        if (!closed) {
          errors.push(`Unterminated character class in rule "${ruleName}".`);
        }
        continue;
      }
      if (ch === '(') {
        parenDepth++;
        i++;
        continue;
      }
      if (ch === ')') {
        parenDepth--;
        if (parenDepth < 0) {
          errors.push(`Unmatched ")" in rule "${ruleName}".`);
        }
        i++;
        continue;
      }
      if (ch === '{') {
        errors.push(`Unsupported "{m,n}" quantifier found in rule "${ruleName}".`);
        i++;
        continue;
      }
      if (ch === '|' || ch === '?' || ch === '*' || ch === '+') {
        i++;
        continue;
      }
      if (/[a-z]/.test(ch)) {
        let end = i + 1;
        while (end < body.length && /[a-z0-9-]/.test(body[end])) {
          end++;
        }
        refs.push(body.slice(i, end));
        i = end;
        continue;
      }
      errors.push(`Unexpected token "${ch}" in rule "${ruleName}".`);
      i++;
    }

    if (parenDepth !== 0) {
      errors.push(`Unbalanced parentheses in rule "${ruleName}".`);
    }

    for (const ref of refs) {
      if (!definitions.has(ref)) {
        errors.push(`Undefined non-terminal "${ref}" referenced in rule "${ruleName}".`);
      }
    }
  }

  return { ok: errors.length === 0, errors, ruleCount: definitions.size };
}

function estimateConservativeTokens(text) {
  return Math.ceil(text.length / 3);
}

/**
 * Validates contracts/ SSOT artifacts when populated (B02+).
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
  const ajv = createContractsAjv();
  const validators = new Map();

  for (const file of schemaFiles) {
    const fullPath = join(schemasDir, file);
    try {
      const schemaObj = JSON.parse(readFileSync(fullPath, 'utf8'));
      const validate = ajv.compile(schemaObj);
      validators.set(file, validate);
    } catch (err) {
      errors.push(
        `Invalid schema contracts/schemas/${file}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  const gbnfPath = join(contractsDir, 'dsl.gbnf');
  const promptsPath = join(contractsDir, 'prompts.json');
  const probesPath = join(contractsDir, 'gate2-probes.json');

  const populated = existsSync(gbnfPath) || existsSync(promptsPath) || schemaFiles.length > 0;
  if (populated) {
    for (const expected of EXPECTED_SCHEMAS) {
      if (!validators.has(expected)) {
        errors.push(`Missing required JSON Schema: contracts/schemas/${expected}`);
      }
    }
  }

  let prompts = null;
  let expectedContractVersion = null;
  let sha256OfGbnf = null;

  if (existsSync(gbnfPath)) {
    const gbnfText = readFileSync(gbnfPath, 'utf8');
    const gbnfRes = validateGbnfSyntax(gbnfText);
    if (!gbnfRes.ok) {
      errors.push(...gbnfRes.errors);
    }
    const sha256 = createHash('sha256').update(Buffer.from(gbnfText, 'utf8')).digest('hex');
    expectedContractVersion = `dsl-v1-${sha256.slice(0, 12)}`;
    sha256OfGbnf = sha256;
  }

  // B02-M03: prompts.json is validated on its own terms — deleting dsl.gbnf
  // must never silence the prompts validator. The GBNF-hash/version checks run
  // only when the grammar file is present.
  if (existsSync(promptsPath)) {
    try {
      prompts = JSON.parse(readFileSync(promptsPath, 'utf8'));
      const validatePrompts = validators.get('prompts.schema.json');
      if (validatePrompts && !validatePrompts(prompts)) {
        for (const err of validatePrompts.errors ?? []) {
          errors.push(`contracts/prompts.json schema error at ${err.instancePath || '/'}: ${err.message}`);
        }
      }
      if (expectedContractVersion) {
        if (prompts.dsl_gbnf_sha256 !== sha256OfGbnf) {
          errors.push(
            `contracts/prompts.json dsl_gbnf_sha256 mismatch: expected ${sha256OfGbnf}, got ${prompts.dsl_gbnf_sha256}`
          );
        }
        if (prompts.contract_version !== expectedContractVersion) {
          errors.push(
            `contracts/prompts.json contract_version mismatch: expected ${expectedContractVersion}, got ${prompts.contract_version}`
          );
        }
      }

        // Assert zero <think> or <thinking> tags in system prompts or abstain pool
      const textSurfaces = [
        ['tasks.dsl.system_prompt', prompts.tasks?.dsl?.system_prompt ?? ''],
        ['tasks.prose.system_prompt', prompts.tasks?.prose?.system_prompt ?? ''],
      ];
      for (const [bucket, list] of Object.entries(prompts.abstain_pool?.buckets ?? {})) {
        if (Array.isArray(list)) {
          list.forEach((item, idx) => textSurfaces.push([`abstain_pool.${bucket}[${idx}]`, item]));
        }
      }
      for (const [label, text] of textSurfaces) {
        if (/<\/?think(?:ing)?>/i.test(text)) {
          errors.push(`Prohibited <think>/<thinking> tag found in contracts/prompts.json (${label}).`);
        }
      }

      // Enforce <= 768 token budget with realistic user payload margin
      const dslEst = estimateConservativeTokens(prompts.tasks.dsl.system_prompt) + prompts.tasks.dsl.max_tokens;
      const proseEst =
        estimateConservativeTokens(prompts.tasks.prose.system_prompt) + prompts.tasks.prose.max_tokens;
      if (dslEst > 680) {
        errors.push(`Task A prompt + max_tokens (${dslEst} est.) leaves insufficient headroom under 768.`);
      }
      if (proseEst > 620) {
        errors.push(`Task B prompt + max_tokens (${proseEst} est.) leaves insufficient headroom under 768.`);
      }
    } catch (err) {
      errors.push(`Failed validating contracts/prompts.json: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else if (existsSync(gbnfPath)) {
    errors.push('contracts/dsl.gbnf exists without contracts/prompts.json.');
  }

  if (existsSync(probesPath)) {
    try {
      const gate2 = JSON.parse(readFileSync(probesPath, 'utf8'));
      if (expectedContractVersion && gate2.contract_version !== expectedContractVersion) {
        errors.push(
          `contracts/gate2-probes.json contract_version mismatch: expected ${expectedContractVersion}, got ${gate2.contract_version}`
        );
      }
      if (!Array.isArray(gate2.probes) || gate2.probes.length !== 3) {
        errors.push('contracts/gate2-probes.json must contain exactly 3 probes.');
      } else {
        const expectedIds = new Set(['breeding_plan', 'abstain', 'prose']);
        const seenIds = new Set();
        for (const probe of gate2.probes) {
          seenIds.add(probe.probe_id);
          if (!Array.isArray(probe.messages) || probe.messages.length !== 2) {
            errors.push(`Gate2 probe "${probe.probe_id}" must have exactly 2 messages (system, user).`);
            continue;
          }
          const sysMsg = probe.messages[0];
          const userMsg = probe.messages[1];
          if (prompts) {
            const expectedSys = prompts.tasks?.[probe.task]?.system_prompt;
            if (sysMsg?.content !== expectedSys) {
              errors.push(`Gate2 probe "${probe.probe_id}" system prompt differs from contracts/prompts.json.`);
            }
            const expectedRendered =
              `<|im_start|>system\n${sysMsg.content}<|im_end|>\n` +
              `<|im_start|>user\n${userMsg.content}<|im_end|>\n` +
              `<|im_start|>assistant\n${prompts.chat_template.assistant_prefix}`;
            if (probe.expected_rendered_prompt !== expectedRendered) {
              errors.push(`Gate2 probe "${probe.probe_id}" expected_rendered_prompt does not match Qwen3.5 template.`);
            }
            const totalEst =
              estimateConservativeTokens(probe.expected_rendered_prompt) +
              prompts.tasks[probe.task].max_tokens;
            if (totalEst > 768) {
              errors.push(`Gate2 probe "${probe.probe_id}" exceeds 768 token budget (${totalEst} est.).`);
            }
          }
        }
        for (const reqId of expectedIds) {
          if (!seenIds.has(reqId)) {
            errors.push(`contracts/gate2-probes.json is missing required probe "${reqId}".`);
          }
        }
      }
    } catch (err) {
      errors.push(`Failed validating contracts/gate2-probes.json: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else if (populated) {
    errors.push('Missing required contracts/gate2-probes.json.');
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
