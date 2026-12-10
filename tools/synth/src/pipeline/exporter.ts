import { mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { parseDsl } from '@pokebreeder/core';
import type { LoadedContracts } from '../contracts-loader.ts';
import {
  buildNgrams,
  extractEntityPairKey,
  extractGoldenPairKeys,
  GOLDEN_NEAR_DUP_THRESHOLD,
  jaccardSimilarity,
  normalizeQueryKey,
} from '../sampler/dedup.ts';
import type { DatasetRow, SynthCategory, SynthMode } from '../types.ts';
import { splitGroupedRows } from './splitter.ts';

export interface ExportOptions {
  outDir: string;
  mode: SynthMode;
  imatrixLineCount: number;
  contracts: LoadedContracts;
  rows: DatasetRow[];
  telemetryReport: Record<string, unknown>;
  allowDocumentedCutLine?: boolean;
  allowPartialQuotaWaiver?: boolean;
}

export interface ValidationAuditResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  stats: {
    trainRows: number;
    valRows: number;
    testRows: number;
    taskARows: number;
    taskBRows: number;
    imatrixLines: number;
    teacherCounts: Record<string, number>;
    goldenPairHoldoutRatio: number | null;
    cutLineFreeze?: boolean;
    partialQuotaWaiver?: boolean;
  };
}

function createDatasetRowValidator(schema: Record<string, unknown>) {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  return ajv.compile<DatasetRow>(schema);
}

/**
 * Formats a `train` row using exact Qwen3.5 ChatML framing with preserved newlines
 * inside Form A DSL and `<SOLVER_RESULT>` payloads for `llama-imatrix`.
 */
export function formatImatrixSample(row: DatasetRow): string {
  return [
    `<|im_start|>system\n${row.messages[0].content.trim()}<|im_end|>`,
    `<|im_start|>user\n${row.messages[1].content.trim()}<|im_end|>`,
    `<|im_start|>assistant\n<think>\n\n</think>\n\n${row.messages[2].content.trim()}<|im_end|>`,
  ].join('\n');
}

const IMATRIX_CHATML_BLOCK_RE =
  /<\|im_start\|>system\n[\s\S]*?<\|im_end\|>\n<\|im_start\|>user\n[\s\S]*?<\|im_end\|>\n<\|im_start\|>assistant\n<think>\n\n<\/think>\n\n[\s\S]*?<\|im_end\|>/g;

export function parseImatrixCalibrationBlocks(content: string): string[] {
  const normalized = content.replace(/\r\n/g, '\n');
  return normalized.match(IMATRIX_CHATML_BLOCK_RE) ?? [];
}

/**
 * Samples `imatrix-calib.txt` strictly from `train` rows across Task A and Task B.
 */
export function buildImatrixCalibrationLines(trainRows: DatasetRow[], maxLines: number): string[] {
  const taskARows = trainRows.filter((r) => r.task === 'dsl');
  const taskBRows = trainRows.filter((r) => r.task === 'prose');
  const targetA = Math.min(taskARows.length, Math.ceil(maxLines * 0.6));
  const targetB = Math.min(taskBRows.length, maxLines - targetA);

  const selected: string[] = [];
  const pickEvenly = (pool: DatasetRow[], count: number) => {
    if (count <= 0 || pool.length === 0) return;
    const step = pool.length / count;
    for (let i = 0; i < count; i++) {
      const idx = Math.min(pool.length - 1, Math.floor(i * step));
      selected.push(formatImatrixSample(pool[idx]!));
    }
  };

  pickEvenly(taskARows, targetA);
  pickEvenly(taskBRows, targetB);

  // Top up if one pool was smaller
  for (let i = 0; selected.length < maxLines && i < trainRows.length; i++) {
    const line = formatImatrixSample(trainRows[i]!);
    if (!selected.includes(line)) {
      selected.push(line);
    }
  }
  return selected.slice(0, maxLines);
}

/**
 * Validates rows against `dataset-row.schema.json`, contract_version, prompt parity,
 * split disjointness, and golden-eval disjointness (when golden-eval is loaded).
 */
export function validateDatasetSplits(
  train: DatasetRow[],
  val: DatasetRow[],
  imatrixLines: string[],
  contracts: LoadedContracts,
  options: {
    requireGoldenEval?: boolean;
    checkFullQuotas?: boolean;
    test?: DatasetRow[];
    requireTest?: boolean;
    /** Accept the documented hackathon volume cut-line (GRAPH.md §3.2) when flagged. */
    allowDocumentedCutLine?: boolean;
    /** Accept an explicit human-authorized partial-quota waiver (documented in the summary). */
    allowPartialQuotaWaiver?: boolean;
  } = {}
): ValidationAuditResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const validateRow = createDatasetRowValidator(contracts.datasetRowSchema);
  const test = options.test ?? [];
  if (options.requireTest && test.length === 0) {
    errors.push('Missing or empty test.jsonl required for 90/5/5 dataset split.');
  }

  const allRows = [...train, ...val, ...test];
  const teacherCounts: Record<string, number> = {};
  let taskARows = 0;
  let taskBRows = 0;

  for (const row of allRows) {
    const rowId = row.id;
    if (!validateRow(row)) {
      const msg = (validateRow.errors ?? [])
        .map((e) => `${e.instancePath || '/'}: ${e.message}`)
        .join('; ');
      errors.push(`Schema validation failed on "${rowId}": ${msg}`);
      if (errors.length > 20) break;
    }

    if (row.contract_version !== contracts.prompts.contract_version) {
      errors.push(
        `contract_version mismatch on "${row.id}": expected "${contracts.prompts.contract_version}", got "${row.contract_version}".`
      );
    }

    const expectedSys = contracts.prompts.tasks[row.task].system_prompt;
    if (row.messages[0].content !== expectedSys) {
      errors.push(`System prompt parity mismatch on "${row.id}" (task=${row.task}).`);
    }

    if (row.task === 'dsl') {
      taskARows++;
    } else {
      taskBRows++;
      if (row.intent === 'abstain') {
        errors.push(`Prohibited abstain row "${row.id}" found in Task B (prose).`);
      }
    }

    teacherCounts[row.teacher_model] = (teacherCounts[row.teacher_model] ?? 0) + 1;
  }

  // Split disjointness across train, val, and test (split_group_key, scenario_id, and Task A user_query)
  const trainGroupKeys = new Set(train.map((r) => r.trace.split_group_key));
  const trainScenarioIds = new Set(train.map((r) => r.scenario_id));
  const trainTaskAQueries = new Set(
    train.filter((r) => r.task === 'dsl').map((r) => normalizeQueryKey(r.messages[1].content))
  );
  const valGroupKeys = new Set(val.map((r) => r.trace.split_group_key));
  const valScenarioIds = new Set(val.map((r) => r.scenario_id));
  const valTaskAQueries = new Set(
    val.filter((r) => r.task === 'dsl').map((r) => normalizeQueryKey(r.messages[1].content))
  );

  for (const row of val) {
    if (trainGroupKeys.has(row.trace.split_group_key)) {
      errors.push(`Split leakage on split_group_key "${row.trace.split_group_key}" (train vs val).`);
    }
    if (trainScenarioIds.has(row.scenario_id)) {
      errors.push(`Split leakage on scenario_id "${row.scenario_id}" (train vs val).`);
    }
    if (row.task === 'dsl' && trainTaskAQueries.has(normalizeQueryKey(row.messages[1].content))) {
      errors.push(`Duplicate user_query across train and val (${row.id}).`);
    }
  }

  for (const row of test) {
    if (trainGroupKeys.has(row.trace.split_group_key) || valGroupKeys.has(row.trace.split_group_key)) {
      errors.push(`Split leakage on split_group_key "${row.trace.split_group_key}" (test overlap).`);
    }
    if (trainScenarioIds.has(row.scenario_id) || valScenarioIds.has(row.scenario_id)) {
      errors.push(`Split leakage on scenario_id "${row.scenario_id}" (test overlap).`);
    }
    if (
      row.task === 'dsl' &&
      (trainTaskAQueries.has(normalizeQueryKey(row.messages[1].content)) ||
        valTaskAQueries.has(normalizeQueryKey(row.messages[1].content)))
    ) {
      errors.push(`Duplicate user_query across test and train/val (${row.id}).`);
    }
  }

  // Verify val & test cover all intents and categories when substantial, and egg_bridge is not oversized
  for (const [splitName, splitRows] of [
    ['val.jsonl', val],
    ...(test.length > 0 ? ([['test.jsonl', test]] as const) : []),
  ] as const) {
    if (splitRows.length >= 20) {
      const allIntents = new Set(allRows.map((r) => r.intent));
      const splitIntents = new Set(splitRows.map((r) => r.intent));
      for (const intent of allIntents) {
        if (!splitIntents.has(intent)) {
          errors.push(`Split ${splitName} is missing intent "${intent}".`);
        }
      }
      const allCats = new Set(allRows.map((r) => r.category));
      const splitCats = new Set(splitRows.map((r) => r.category));
      for (const cat of allCats) {
        if (!splitCats.has(cat)) {
          errors.push(`Split ${splitName} is missing category "${cat}".`);
        }
      }
      const ebShare = splitRows.filter((r) => r.intent === 'egg_bridge').length / splitRows.length;
      if (ebShare > 0.25) {
        errors.push(`Split ${splitName} egg_bridge share (${(ebShare * 100).toFixed(1)}%) exceeds 25% cap.`);
      }
    }
  }

  // Verify imatrix samples come strictly from train (never val or test) using exact ChatML format
  const trainLineSet = new Set(train.map(formatImatrixSample));
  const valLineSet = new Set(val.map(formatImatrixSample));
  const testLineSet = new Set(test.map(formatImatrixSample));
  if (imatrixLines.length === 0) {
    errors.push('imatrix-calib.txt has 0 valid ChatML calibration blocks.');
  }
  for (const line of imatrixLines) {
    if (!line.startsWith('<|im_start|>system\n') || !line.includes('<think>\n\n</think>\n\n')) {
      errors.push('imatrix-calib.txt sample does not match Qwen3.5 ChatML template.');
      break;
    }
    if (!trainLineSet.has(line) || valLineSet.has(line) || testLineSet.has(line)) {
      errors.push('imatrix-calib.txt contains sample not exclusively drawn from train.jsonl.');
      break;
    }
  }

  let cutLineFreeze = false;
  let partialQuotaWaiver = false;
  if (options.checkFullQuotas) {
    const exactQuota = taskARows === 8000 && taskBRows === 3200;
    const withinCutLine =
      taskARows >= 4000 && taskARows <= 5000 && taskBRows >= 1600 && taskBRows <= 2000;
    if (!exactQuota) {
      if (withinCutLine && options.allowDocumentedCutLine) {
        cutLineFreeze = true;
      } else if (
        options.allowPartialQuotaWaiver &&
        taskARows >= 4000 &&
        taskBRows >= 1600
      ) {
        partialQuotaWaiver = true;
      } else {
        errors.push(
          `Full quota mismatch: expected 8,000 Task A + 3,200 Task B, got ${taskARows} + ${taskBRows}.`
        );
      }
    }

    const teacherTotal = Object.values(teacherCounts).reduce((a, b) => a + b, 0);
    const deepseekShare =
      teacherTotal > 0 ? (teacherCounts['deepseek-v4.1-flash'] ?? 0) / teacherTotal : 0;
    if (teacherTotal > 0) {
      if (deepseekShare < 0.75 || deepseekShare > 0.93) {
        errors.push(
          `Teacher mix out of range: deepseek-v4.1-flash share ${(deepseekShare * 100).toFixed(1)}% (hard band 75-93%, expected ~85%).`
        );
      } else if (deepseekShare < 0.8 || deepseekShare > 0.9) {
        warnings.push(
          `Teacher mix ${(deepseekShare * 100).toFixed(1)}% is outside the ~85% ±5pp target band.`
        );
      }
    }

    const totalRows = allRows.length;
    if (totalRows > 0) {
      const valShare = val.length / totalRows;
      const testShare = test.length / totalRows;
      if (valShare < 0.035 || valShare > 0.065) {
        errors.push(`Val split share ${(valShare * 100).toFixed(1)}% outside ~5% (90/5/5) target.`);
      }
      if (testShare < 0.035 || testShare > 0.065) {
        errors.push(`Test split share ${(testShare * 100).toFixed(1)}% outside ~5% (90/5/5) target.`);
      }
    }
  }

  let goldenPairHoldoutRatio: number | null = null;
  if (options.requireGoldenEval) {
    // Golden Eval disjointness is a full-run (QG3) gate only: pilot `--verify-only`
    // validates the requirements its own mode declared (B03-M2 scoping, not a
    // relaxation — full runs still fail on any overlap or holdout shortfall).
    if (!contracts.goldenEval || contracts.goldenEval.length === 0) {
      errors.push('Missing contracts/golden-eval.jsonl required for QG3 full dataset disjointness gate.');
    } else {
      const trainQueries = new Set(
        allRows
          .filter((r) => r.task === 'dsl')
          .map((r) => normalizeQueryKey(r.messages[1].content))
      );
      const trainGrams = allRows
        .filter((r) => r.task === 'dsl')
        .map((r) => buildNgrams(r.messages[1].content));

      const trainPairs = new Set<string>();
      for (const r of train) {
        if (r.task !== 'dsl') continue;
        try {
          const pair = extractEntityPairKey(parseDsl(r.messages[2].content));
          if (pair) trainPairs.add(pair);
        } catch {
          // ignore
        }
      }

      const goldenPairs = extractGoldenPairKeys(contracts.goldenEval, { excludeIconic: true });
      for (const g of contracts.goldenEval) {
        const gNorm = normalizeQueryKey(g.user_query);
        if (trainQueries.has(gNorm)) {
          errors.push(`Golden eval exact user_query overlap on "${g.id}".`);
          break;
        }
        const gGram = buildNgrams(gNorm);
        for (const tg of trainGrams) {
          if (jaccardSimilarity(gGram, tg) >= GOLDEN_NEAR_DUP_THRESHOLD) {
            errors.push(`Golden eval near-duplicate overlap on "${g.id}".`);
            break;
          }
        }
      }

      if (goldenPairs.size > 0) {
        let unseen = 0;
        for (const gp of goldenPairs) {
          if (!trainPairs.has(gp)) unseen++;
        }
        goldenPairHoldoutRatio = Number((unseen / goldenPairs.size).toFixed(4));
        if (goldenPairHoldoutRatio < 0.35) {
          errors.push(
            `Golden eval unseen entity-pair holdout ratio (${(goldenPairHoldoutRatio * 100).toFixed(1)}%) is below ~35% target.`
          );
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats: {
      trainRows: train.length,
      valRows: val.length,
      testRows: test.length,
      taskARows,
      taskBRows,
      imatrixLines: imatrixLines.length,
      teacherCounts,
      goldenPairHoldoutRatio,
      cutLineFreeze,
      partialQuotaWaiver,
    },
  };
}

export function exportDatasetArtifacts(options: ExportOptions): {
  audit: ValidationAuditResult;
  trainPath: string;
  valPath: string;
  testPath: string;
  imatrixPath: string;
  reportPath: string;
} {
  const { train, val, test, splitStats } = splitGroupedRows(options.rows, 0.05, 0.05);
  const imatrixLines = buildImatrixCalibrationLines(train, options.imatrixLineCount);

  const audit = validateDatasetSplits(train, val, imatrixLines, options.contracts, {
    requireGoldenEval: options.mode === 'full',
    checkFullQuotas: options.mode === 'full',
    allowDocumentedCutLine: options.allowDocumentedCutLine,
    allowPartialQuotaWaiver: options.allowPartialQuotaWaiver,
    test,
    requireTest: true,
  });

  if (!audit.ok) {
    throw new Error(`Dataset validation failed:\n  - ${audit.errors.join('\n  - ')}`);
  }
  for (const w of audit.warnings) console.warn('[synth:export] WARN:', w);

  mkdirSync(options.outDir, { recursive: true });
  const trainPath = join(options.outDir, 'train.jsonl');
  const valPath = join(options.outDir, 'val.jsonl');
  const testPath = join(options.outDir, 'test.jsonl');
  const imatrixPath = join(options.outDir, 'imatrix-calib.txt');
  const reportFilename = options.mode === 'full' ? 'synth-summary.json' : 'pilot-audit-report.json';
  const reportPath = join(options.outDir, reportFilename);

  writeFileSync(trainPath, `${train.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');
  writeFileSync(valPath, `${val.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');
  writeFileSync(testPath, `${test.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');
  writeFileSync(imatrixPath, `${imatrixLines.join('\n\n')}\n`, 'utf8');

  const categoryCounts: Record<SynthCategory, { taskA: number; taskB: number }> = {
    direct: { taskA: 0, taskB: 0 },
    multi_constraint: { taskA: 0, taskB: 0 },
    colloquial_slang: { taskA: 0, taskB: 0 },
    impossible_empty: { taskA: 0, taskB: 0 },
    out_of_scope_abstain: { taskA: 0, taskB: 0 },
    multi_hop_hard: { taskA: 0, taskB: 0 },
    in_domain_utility: { taskA: 0, taskB: 0 },
  };
  for (const r of options.rows) {
    if (r.task === 'dsl') categoryCounts[r.category].taskA++;
    else categoryCounts[r.category].taskB++;
  }

  const reportObj = {
    mode: options.mode,
    created_at: new Date().toISOString(),
    contract_version: options.contracts.prompts.contract_version,
    split_stats: splitStats,
    validation_stats: audit.stats,
    category_counts: categoryCounts,
    ...options.telemetryReport,
  };
  writeFileSync(reportPath, `${JSON.stringify(reportObj, null, 2)}\n`, 'utf8');

  return { audit, trainPath, valPath, testPath, imatrixPath, reportPath };
}

/**
 * Verifies an already-exported dataset directory (`QG3` `--verify-only` mode).
 */
export function verifyExistingDatasetDir(
  datasetDir: string,
  contracts: LoadedContracts,
  options: { requireGoldenEval?: boolean; checkFullQuotas?: boolean } = {}
): ValidationAuditResult {
  const readJsonl = (filePath: string): DatasetRow[] =>
    readFileSync(filePath, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => JSON.parse(l) as DatasetRow);

  const train = readJsonl(join(datasetDir, 'train.jsonl'));
  const val = readJsonl(join(datasetDir, 'val.jsonl'));
  const test = readJsonl(join(datasetDir, 'test.jsonl'));
  const imatrixLines = parseImatrixCalibrationBlocks(
    readFileSync(join(datasetDir, 'imatrix-calib.txt'), 'utf8')
  );

  let allowDocumentedCutLine = false;
  let allowPartialQuotaWaiver = false;
  const reportPath = join(datasetDir, 'synth-summary.json');
  if (existsSync(reportPath)) {
    try {
      const summary = JSON.parse(readFileSync(reportPath, 'utf8')) as {
        cut_line_freeze?: boolean;
        partial_quota_waiver?: boolean;
      };
      allowDocumentedCutLine = summary.cut_line_freeze === true;
      allowPartialQuotaWaiver = summary.partial_quota_waiver === true;
    } catch {
      allowDocumentedCutLine = false;
      allowPartialQuotaWaiver = false;
    }
  }

  return validateDatasetSplits(train, val, imatrixLines, contracts, {
    ...options,
    allowDocumentedCutLine,
    allowPartialQuotaWaiver,
    test,
    requireTest: true,
  });
}
