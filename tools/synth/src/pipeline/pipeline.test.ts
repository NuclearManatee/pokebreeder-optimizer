import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, parseDsl } from '@pokebreeder/core';
import { loadContracts, resolveRepoRoot, type GoldenEvalEntry } from '../contracts-loader.ts';
import type { DatasetRow, ScenarioSeed } from '../types.ts';
import {
  buildImatrixCalibrationLines,
  exportDatasetArtifacts,
  parseImatrixCalibrationBlocks,
  validateDatasetSplits,
} from './exporter.ts';
import {
  AdmissionQueue,
  buildStratifiedAuditSamples,
  deriveNeedB,
  parseCliArgs,
  rebuildResumeDedupState,
  resolveQuotaOutcome,
  type AuditSampleEntry,
} from './cli.ts';
import { compareCodeUnit } from '../code-unit-compare.ts';
import { splitGroupedRows } from './splitter.ts';
import { getQuotaTarget } from '../sampler/program-first.ts';
import { CheckpointStore, computeSeedFingerprint, type CheckpointEntry } from '../llm/teacher-router.ts';
import { QueryDeduplicator } from '../sampler/dedup.ts';

function makeValidRow(overrides: Partial<DatasetRow> & { id: string; scenario_id: string }): DatasetRow {
  const contracts = loadContracts(resolveRepoRoot());
  const task = overrides.task ?? 'dsl';
  const intent = overrides.intent ?? 'breeding_plan';
  const sysPrompt = contracts.prompts.tasks[task].system_prompt;
  return {
    id: overrides.id,
    scenario_id: overrides.scenario_id,
    task,
    intent,
    category: overrides.category ?? 'direct',
    teacher_model: overrides.teacher_model ?? 'deepseek-v4.1-flash',
    contract_version: overrides.contract_version ?? contracts.prompts.contract_version,
    messages: overrides.messages ?? [
      { role: 'system', content: sysPrompt },
      { role: 'user', content: `How do I breed Dragon Dance onto Squirtle (${overrides.id})?` },
      {
        role: 'assistant',
        content:
          task === 'dsl'
            ? 'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance'
            : 'Breed a Male Horsea knowing Dragon Dance at Lv. 30 with a Female Squirtle.',
      },
    ],
    trace: overrides.trace ?? {
      split_group_key: `breeding_plan::squirtle::dragon-dance::${overrides.scenario_id}`,
      style_register: 'direct',
      apigen_judge_model: 'gemma4',
      apigen_verdict: 'PASS',
      ...(task === 'prose'
        ? {
            nonce: 'a1b2c3',
            solver_status: 'ok',
            total_solutions: 3,
            shown: 1,
          }
        : {}),
    },
  };
}

describe('D4 · Synchronized Grouped Splitter, Schema Validator & Exporter', () => {
  it('assigns Task A and Task B rows sharing a split_group_key to the exact same partition', () => {
    const rows: DatasetRow[] = [];
    for (let i = 1; i <= 20; i++) {
      const scn = `scn_${String(i).padStart(5, '0')}`;
      const groupKey = `breeding_plan::target_${i}::move_${i}`;
      rows.push(
        makeValidRow({
          id: `${scn}_dsl`,
          scenario_id: scn,
          task: 'dsl',
          trace: {
            split_group_key: groupKey,
            style_register: 'direct',
            apigen_judge_model: 'gemma4',
            apigen_verdict: 'PASS',
          },
        })
      );
      if (i % 2 === 0) {
        rows.push(
          makeValidRow({
            id: `${scn}_prose`,
            scenario_id: scn,
            task: 'prose',
            trace: {
              split_group_key: groupKey,
              style_register: 'direct',
              apigen_judge_model: 'gemma4',
              apigen_verdict: 'PASS',
              nonce: 'deadbe',
              solver_status: 'ok',
              total_solutions: 2,
              shown: 1,
            },
          })
        );
      }
    }

    const split = splitGroupedRows(rows, 0.1, 0.1);
    const trainGroups = new Set(split.train.map((r) => r.trace.split_group_key));
    const valGroups = new Set(split.val.map((r) => r.trace.split_group_key));
    const testGroups = new Set(split.test.map((r) => r.trace.split_group_key));
    for (const g of valGroups) {
      expect(trainGroups.has(g)).toBe(false);
      expect(testGroups.has(g)).toBe(false);
    }
    for (const g of testGroups) {
      expect(trainGroups.has(g)).toBe(false);
    }
    const rows40: DatasetRow[] = [];
    for (let i = 1; i <= 40; i++) {
      const scn = `scn_${String(i).padStart(5, '0')}`;
      rows40.push(
        makeValidRow({
          id: `${scn}_dsl`,
          scenario_id: scn,
          task: 'dsl',
          trace: {
            split_group_key: `breeding_plan::target_${i}::move_${i}`,
            style_register: 'direct',
            apigen_judge_model: 'gemma4',
            apigen_verdict: 'PASS',
          },
        })
      );
    }
    const split40 = splitGroupedRows(rows40, 0.05, 0.05);
    expect(split40.val.length).toBeGreaterThanOrEqual(2);
    expect(split40.test.length).toBeGreaterThanOrEqual(2);
    expect(split40.train.length + split40.val.length + split40.test.length).toBe(40);
  });

  it('validates 100% of rows against dataset-row.schema.json, prompts.json, and train-only imatrix', () => {
    const contracts = loadContracts(resolveRepoRoot());
    const tmpDir = mkdtempSync(join(tmpdir(), 'pokebreeder-synth-'));
    try {
      const rows: DatasetRow[] = [];
      for (let i = 1; i <= 20; i++) {
        const scn = `scn_${String(i).padStart(5, '0')}`;
        const gk = `breeding_plan::squirtle::move_${i}`;
        rows.push(
          makeValidRow({
            id: `${scn}_dsl`,
            scenario_id: scn,
            task: 'dsl',
            trace: {
              split_group_key: gk,
              style_register: 'direct',
              apigen_judge_model: 'gemma4',
              apigen_verdict: 'PASS',
            },
          })
        );
      }

      const exported = exportDatasetArtifacts({
        outDir: tmpDir,
        mode: 'mini',
        imatrixLineCount: 8,
        contracts,
        rows,
        telemetryReport: {},
      });

      expect(exported.audit.ok).toBe(true);
      expect(exported.audit.stats.testRows).toBeGreaterThanOrEqual(1);
      const testLines = readFileSync(exported.testPath, 'utf8').trim().split('\n').filter(Boolean);
      expect(testLines.length).toBe(exported.audit.stats.testRows);
      const imatrixContent = readFileSync(exported.imatrixPath, 'utf8');
      const imatrixBlocks = parseImatrixCalibrationBlocks(imatrixContent);
      expect(imatrixBlocks.length).toBe(8);
      expect(imatrixContent).not.toContain('[DSL] User:');
      expect(imatrixContent).toContain('<|im_start|>system\n');
      expect(imatrixContent).toContain('<think>\n\n</think>\n\nintent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance<|im_end|>');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects prompt mismatch, contract_version drift, abstain in Task B, and val leakage in imatrix', () => {
    const contracts = loadContracts(resolveRepoRoot());
    const train = [makeValidRow({ id: 'scn_00001_dsl', scenario_id: 'scn_00001' })];
    const val = [
      makeValidRow({
        id: 'scn_00002_prose',
        scenario_id: 'scn_00002',
        task: 'prose',
        intent: 'abstain',
        contract_version: 'dsl-v1-000000000000',
        messages: [
          { role: 'system', content: 'Tampered system prompt that does not match contracts/prompts.json at all!' },
          { role: 'user', content: 'User query for val' },
          { role: 'assistant', content: 'Refusal prose' },
        ],
      }),
    ];
    const badImatrix = buildImatrixCalibrationLines(val, 1);
    const res = validateDatasetSplits(train, val, badImatrix, contracts);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('contract_version mismatch'))).toBe(true);
    expect(res.errors.some((e) => e.includes('System prompt parity mismatch'))).toBe(true);
    expect(res.errors.some((e) => e.includes('Prohibited abstain row'))).toBe(true);
    expect(res.errors.some((e) => e.includes('imatrix-calib.txt'))).toBe(true);
  });

  it('stratifies grouped splitter across all 4 intents and 7 categories and samples audit sheets across all strata + failures', () => {
    const cats = [
      'direct',
      'multi_constraint',
      'colloquial_slang',
      'impossible_empty',
      'out_of_scope_abstain',
      'multi_hop_hard',
      'in_domain_utility',
    ] as const;
    const rows: DatasetRow[] = [];
    let idNum = 1;

    // Create proportional multi-group dataset spanning all 4 intents and 7 categories
    for (const cat of cats) {
      const intentForCat =
        cat === 'out_of_scope_abstain'
          ? (['abstain'] as const)
          : cat === 'multi_hop_hard'
            ? (['breeding_plan'] as const)
            : cat === 'in_domain_utility'
              ? (['breeding_plan', 'egg_bridge'] as const)
              : (['breeding_plan', 'evolution_path', 'egg_bridge'] as const);
      for (const intent of intentForCat) {
        const count = intent === 'egg_bridge' ? 6 : 12;
        for (let i = 0; i < count; i++) {
          const scn = `scn_${String(idNum++).padStart(5, '0')}`;
          const gk = `${intent}::${cat}::grp_${i}`;
          rows.push(
            makeValidRow({
              id: `${scn}_dsl`,
              scenario_id: scn,
              task: 'dsl',
              intent,
              category: cat,
              trace: {
                split_group_key: gk,
                style_register: 'direct',
                apigen_judge_model: 'gemma4',
                apigen_verdict: 'PASS',
              },
            })
          );
          if (intent !== 'abstain' && i % 2 === 0) {
            rows.push(
              makeValidRow({
                id: `${scn}_prose`,
                scenario_id: scn,
                task: 'prose',
                intent,
                category: cat,
                trace: {
                  split_group_key: gk,
                  style_register: 'direct',
                  apigen_judge_model: 'gemma4',
                  apigen_verdict: 'PASS',
                  nonce: 'ab12cd',
                  solver_status: 'ok',
                  total_solutions: 2,
                  shown: 1,
                },
              })
            );
          }
        }
      }
    }

    const split = splitGroupedRows(rows, 0.05, 0.05);
    expect(new Set(split.val.map((r) => r.intent))).toEqual(
      new Set(['breeding_plan', 'evolution_path', 'egg_bridge', 'abstain'])
    );
    expect(new Set(split.val.map((r) => r.category)).size).toBe(7);
    expect(split.test.length).toBeGreaterThan(0);
    const splitValEbShare = split.val.filter((r) => r.intent === 'egg_bridge').length / split.val.length;
    const splitTestEbShare = split.test.filter((r) => r.intent === 'egg_bridge').length / split.test.length;
    expect(splitValEbShare).toBeLessThanOrEqual(0.2);
    expect(splitTestEbShare).toBeLessThanOrEqual(0.2);

    // P1 #11: Stratified audit sampler covers all gemma4 failures (up to 15), all 7 categories, and both tasks
    const passedPool: AuditSampleEntry[] = rows.map((r) => ({
      scenario_id: r.scenario_id,
      task: r.task,
      category: r.category,
      style_register: 'direct',
      verdict: 'PASS',
      judge_stage: 'stage3_gemma4',
      reason_code: 'OK',
      user_query: r.messages[1].content,
    }));
    const failedPool: AuditSampleEntry[] = Array.from({ length: 8 }, (_, idx) => ({
      scenario_id: `scn_fail_${idx}`,
      task: idx % 2 === 0 ? 'dsl' : 'prose',
      category: cats[idx % cats.length]!,
      style_register: 'gamer_slang',
      verdict: 'FAIL',
      judge_stage: 'stage3_gemma4',
      reason_code: 'SLOT_MISMATCH',
      user_query: `Bad query ${idx}`,
    }));

    const audit = buildStratifiedAuditSamples(failedPool, passedPool, 50, 20261208);
    expect(audit.length).toBe(50);
    expect(audit.filter((a) => a.verdict === 'FAIL').length).toBe(8);
    expect(new Set(audit.map((a) => a.category)).size).toBe(7);
    expect(new Set(audit.map((a) => a.task))).toEqual(new Set(['dsl', 'prose']));
  });

  it('maps --cover 5 to pilot, --cover 100 to full, defaults to 100 (full), and preserves explicit --mode', () => {
    expect(parseCliArgs([]).mode).toBe('full');
    expect(parseCliArgs([]).cover).toBe(100);
    expect(parseCliArgs(['--cover', '5']).mode).toBe('pilot');
    expect(parseCliArgs(['--cover=5']).mode).toBe('pilot');
    expect(parseCliArgs(['--cover', '100']).mode).toBe('full');
    expect(parseCliArgs(['--mode', 'pilot']).mode).toBe('pilot');
    expect(parseCliArgs(['--mode', 'mini']).mode).toBe('mini');
    expect(parseCliArgs(['--mode', 'pilot', '--cover', '5']).mode).toBe('pilot');
    expect(() => parseCliArgs(['--cover', '50'])).toThrow(/Invalid --cover/);
    expect(() => parseCliArgs(['--cover'])).toThrow(/Invalid --cover/);
    expect(() => parseCliArgs(['--mode', 'pilot', '--cover', '100'])).toThrow(/Conflicting/);
  });

  it('checkpoints are append-only with last-wins and preserve contract/fingerprint/attempt fields', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'pokebreeder-checkpoint-'));
    try {
      const path = join(tmpDir, 'checkpoint.jsonl');
      const store = new CheckpointStore(path);
      const base = {
        scenarioId: 'scn_00001',
        teacherModel: 'deepseek-v4.1-flash' as const,
        userQuery: 'How do I breed Dragon Dance onto Squirtle?',
        stage1Ok: false,
        stage2Ok: false,
        stage3TaskAVerdict: 'FAIL' as const,
        stage3TaskAReason: 'SLOT_MISMATCH',
        contractVersion: 'dsl-v1-799c85c7dbf5',
        goldDslHash: computeSeedFingerprint('intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance'),
        attempt: 1,
        timestamp: '2026-12-09T00:00:00.000Z',
      };
      store.append(base);
      store.append({ ...base, stage3TaskAVerdict: 'PASS', stage3TaskAReason: 'OK', attempt: 2 });

      const loaded = store.loadCompleted();
      const entry = loaded.get('scn_00001');
      expect(entry?.stage3TaskAVerdict).toBe('PASS');
      expect(entry?.attempt).toBe(2);
      expect(entry?.contractVersion).toBe('dsl-v1-799c85c7dbf5');
      expect(entry?.goldDslHash).toBe(computeSeedFingerprint('intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance'));
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('AdmissionQueue grants FIFO turns and release is idempotent', async () => {
    const queue = new AdmissionQueue();
    const t1 = queue.reserve();
    const t2 = queue.reserve();
    const t3 = queue.reserve();
    const order: number[] = [];
    await Promise.all([
      t1.ready.then(() => {
        order.push(1);
        t1.release();
      }),
      t2.ready.then(() => {
        order.push(2);
        t2.release();
        t2.release();
      }),
      t3.ready.then(() => {
        order.push(3);
        t3.release();
      }),
    ]);
    expect(order).toEqual([1, 2, 3]);
  });

  it('resolveQuotaOutcome requires exact quotas unless the cut-line is explicitly accepted', () => {
    const quota = getQuotaTarget('full');
    expect(resolveQuotaOutcome(8000, 3200, quota, 'full', false)).toMatchObject({
      ok: true,
      cutLineFreeze: false,
    });
    expect(resolveQuotaOutcome(4500, 1800, quota, 'full', false).ok).toBe(false);
    expect(resolveQuotaOutcome(4500, 1800, quota, 'full', true)).toMatchObject({
      ok: true,
      cutLineFreeze: true,
    });
    expect(resolveQuotaOutcome(3999, 1800, quota, 'full', true).ok).toBe(false);
    expect(resolveQuotaOutcome(4500, 1800, quota, 'pilot', true).ok).toBe(false);
    // Explicit partial-quota waiver: only in full mode, above the cut-line floor.
    expect(resolveQuotaOutcome(7692, 3135, quota, 'full', false, true)).toMatchObject({
      ok: true,
      partialQuotaWaiver: true,
      cutLineFreeze: false,
    });
    expect(resolveQuotaOutcome(3999, 1800, quota, 'full', false, true).ok).toBe(false);
    expect(resolveQuotaOutcome(4500, 1800, quota, 'pilot', false, true).ok).toBe(false);
  });
});

describe('B03-L1 · parseCliArgs rejects unknown flags and valueless --concurrency', () => {
  it('rejects unknown --flags and bare positional arguments', () => {
    expect(() => parseCliArgs(['--bogus'])).toThrow(/Unknown CLI flag "--bogus"/);
    expect(() => parseCliArgs(['--export-only', '--wat'])).toThrow(/Unknown CLI flag "--wat"/);
    expect(() => parseCliArgs(['resume.jsonl'])).toThrow(/Unexpected positional argument "resume\.jsonl"/);
  });

  it('requires a value for --concurrency and rejects non-numeric values', () => {
    expect(() => parseCliArgs(['--concurrency'])).toThrow(/--concurrency requires a value/);
    expect(() => parseCliArgs(['--concurrency', 'abc'])).toThrow(/Invalid --concurrency value/);
    expect(() => parseCliArgs(['--concurrency', '0'])).toThrow(/Invalid --concurrency value/);
    expect(parseCliArgs(['--concurrency', '2']).concurrency).toBe(2);
    // Still clamped to the documented <=3 ceiling.
    expect(parseCliArgs(['--concurrency', '99']).concurrency).toBe(3);
  });

  it('keeps accepting every documented flag', () => {
    const args = parseCliArgs([
      '--mode', 'pilot',
      '--wait-offpeak',
      '--allow-peak',
      '--verify-only',
      '--smoke-api',
      '--accept-cut-line',
      '--accept-partial-quota',
      '--export-only',
      '--resume',
    ]);
    expect(args).toMatchObject({
      mode: 'pilot',
      waitOffPeak: true,
      allowPeak: true,
      verifyOnly: true,
      smokeApi: true,
      acceptCutLine: true,
      acceptPartialQuota: true,
      exportOnly: true,
    });
  });
});

describe('B03-M1 · Task B inclusion honours seed.includeTaskB on both flows', () => {
  function makeNeedBSeed(includeTaskB: boolean): Pick<ScenarioSeed, 'includeTaskB' | 'intent' | 'solveResponse'> {
    const solve: NonNullable<ScenarioSeed['solveResponse']> = {
      intent: 'breeding_plan',
      status: 'ok',
      total_solutions: 1,
      solutions: [],
      brainPayload: {
        intent: 'breeding_plan',
        status: 'ok',
        total_solutions: 1,
        shown: 1,
        active_constraints: [],
        top_solution: null,
        notes: [],
        empty_reason: null,
      },
    };
    return { includeTaskB, intent: 'breeding_plan', solveResponse: solve };
  }

  it('never mints Task B from seeds outside the intended stratification', () => {
    expect(
      deriveNeedB({ seed: makeNeedBSeed(false), needA: true, taskBCapacity: true, exportOnly: false })
    ).toBe(false);
    expect(
      deriveNeedB({ seed: makeNeedBSeed(false), needA: true, taskBCapacity: true, exportOnly: true })
    ).toBe(false);
  });

  it('keeps the other exclusion rules intact when includeTaskB is true', () => {
    const seed = makeNeedBSeed(true);
    expect(deriveNeedB({ seed, needA: true, taskBCapacity: true, exportOnly: false })).toBe(true);

    const abstainSeed = { ...seed, intent: 'abstain' as const };
    expect(deriveNeedB({ seed: abstainSeed, needA: true, taskBCapacity: true, exportOnly: false })).toBe(false);

    const noSolve = { ...seed, solveResponse: null };
    expect(deriveNeedB({ seed: noSolve, needA: true, taskBCapacity: true, exportOnly: false })).toBe(false);

    // Normal flow: Task B is only requested when Task A quota still needs filling.
    expect(deriveNeedB({ seed, needA: false, taskBCapacity: true, exportOnly: false })).toBe(false);
    // Export-only/resume flow: replay is independent of Task A quota.
    expect(deriveNeedB({ seed, needA: false, taskBCapacity: true, exportOnly: true })).toBe(true);

    // Capacity gate still applies on both flows.
    expect(deriveNeedB({ seed, needA: true, taskBCapacity: false, exportOnly: false })).toBe(false);
    expect(deriveNeedB({ seed, needA: false, taskBCapacity: false, exportOnly: true })).toBe(false);
  });
});

describe('B03-M3 · splitter and CLI ordering use a stable code-unit comparator', () => {
  it('compareCodeUnit is locale-independent and matches UTF-16 code-unit order', () => {
    expect(compareCodeUnit('a-b', 'ab')).toBe(-1);
    expect(compareCodeUnit('ab', 'a-b')).toBe(1);
    expect(compareCodeUnit('same', 'same')).toBe(0);
    expect(compareCodeUnit('A', 'a')).toBe(-1);
    expect(compareCodeUnit('scn_10', 'scn_2')).toBe(-1); // code-unit: '1' < '2'
  });

  it('orders same-stratum groups by code-unit key even when keys contain hyphens', () => {
    const rows: DatasetRow[] = [];
    for (const groupKey of ['breeding_plan::k-a', 'breeding_plan::ka']) {
      for (let i = 1; i <= 3; i++) {
        rows.push(
          makeValidRow({
            id: `${groupKey}_${i}`,
            scenario_id: `${groupKey}_${i}`,
            trace: {
              split_group_key: groupKey,
              style_register: 'direct',
              apigen_judge_model: 'gemma4',
              apigen_verdict: 'PASS',
            },
          })
        );
      }
    }
    const split = splitGroupedRows(rows, 0.05, 0.05);
    // Both groups must stay in train (a 2-group stratum keeps >=1 group in train),
    // and their train order must follow code-unit key order: 'k-a' < 'ka'.
    expect(split.val).toHaveLength(0);
    expect(split.test).toHaveLength(0);
    expect(split.train.map((r) => r.trace.split_group_key)).toEqual([
      'breeding_plan::k-a',
      'breeding_plan::k-a',
      'breeding_plan::k-a',
      'breeding_plan::ka',
      'breeding_plan::ka',
      'breeding_plan::ka',
    ]);
  });
});

describe('B03-M2 · Golden Eval overlap checks are scoped by requireGoldenEval', () => {
  const golden: GoldenEvalEntry[] = [
    {
      id: 'gold_test_1',
      category: 'direct',
      expected_intent: 'breeding_plan',
      user_query: 'How do I breed Dragon Dance onto Squirtle for real?',
      gold_dsl: 'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance',
      gold_ir: { intent: 'breeding_plan', entities: {} },
    },
  ];

  it('does NOT fail pilot verification on golden overlap when requireGoldenEval is false', () => {
    const contracts = loadContracts(resolveRepoRoot());
    (contracts as { goldenEval?: GoldenEvalEntry[] | null }).goldenEval = golden;
    const train = [makeValidRow({ id: 'scn_00001_dsl', scenario_id: 'scn_00001' })];
    // Overwrite the user query with the exact golden text.
    train[0]!.messages[1].content = 'How do I breed Dragon Dance onto Squirtle for real?';
    const res = validateDatasetSplits(train, [], buildImatrixCalibrationLines(train, 1), contracts, {
      requireGoldenEval: false,
    });
    expect(res.ok).toBe(true);
    expect(res.errors.some((e) => e.includes('Golden eval'))).toBe(false);
    expect(res.stats.goldenPairHoldoutRatio).toBeNull();
  });

  it('STILL enforces golden disjointness and the missing-golden gate when requireGoldenEval is true', () => {
    const contracts = loadContracts(resolveRepoRoot());
    (contracts as { goldenEval?: GoldenEvalEntry[] | null }).goldenEval = golden;
    const train = [makeValidRow({ id: 'scn_00001_dsl', scenario_id: 'scn_00001' })];
    train[0]!.messages[1].content = 'How do I breed Dragon Dance onto Squirtle for real?';
    const res = validateDatasetSplits(train, [], [], contracts, { requireGoldenEval: true });
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('Golden eval exact user_query overlap'))).toBe(true);

    // Missing golden file is a hard error only under the full-run gate.
    const noGolden = { ...contracts, goldenEval: null };
    expect(
      validateDatasetSplits(
        [makeValidRow({ id: 'scn_00002_dsl', scenario_id: 'scn_00002' })],
        [],
        buildImatrixCalibrationLines([makeValidRow({ id: 'scn_00002_dsl', scenario_id: 'scn_00002' })], 1),
        noGolden,
        { requireGoldenEval: true }
      ).ok
    ).toBe(false);
    expect(
      validateDatasetSplits(
        [makeValidRow({ id: 'scn_00003_dsl', scenario_id: 'scn_00003' })],
        [],
        buildImatrixCalibrationLines([makeValidRow({ id: 'scn_00003_dsl', scenario_id: 'scn_00003' })], 1),
        noGolden,
        { requireGoldenEval: false }
      ).ok
    ).toBe(true);
  });
});

describe('R2-DELTA-4 · resumed dedup state is rebuilt deterministically from admitted checkpoint rows', () => {
  const CV = 'dsl-v1-testcontract';
  const dsl = 'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance';
  const q1 = 'How do I breed Dragon Dance onto Squirtle safely?';
  const q2 = 'How do I breed Belly Drum onto Charmander quickly?';
  const q3 = q1; // exact duplicate: a fresh run rejects it during admission
  const q4 = 'How do I breed Aqua Jet onto Totodile today?';
  const q5 = 'How do I breed Leaf Blade onto Grotle tonight?';
  const queryTexts: Record<string, string> = { scn_1: q1, scn_2: q2, scn_3: q3, scn_4: q4, scn_5: q5 };

  function makeSeed(scenarioId: string): ScenarioSeed {
    return {
      scenarioId,
      category: 'direct',
      intent: 'breeding_plan',
      styleRegister: 'direct',
      splitGroupKey: `breeding_plan::squirtle::${scenarioId}`,
      entityPairKey: null,
      goldDsl: dsl,
      goldIr: parseDsl(dsl, DEFAULT_SETTINGS),
      sessionSettings: DEFAULT_SETTINGS,
      solveResponse: null,
      includeTaskB: false,
    };
  }

  const seeds = ['scn_1', 'scn_2', 'scn_3', 'scn_4', 'scn_5'].map(makeSeed);

  function passEntry(scenarioId: string, userQuery: string, opts: Partial<CheckpointEntry> = {}): CheckpointEntry {
    return {
      scenarioId,
      teacherModel: 'deepseek-v4.1-flash',
      userQuery,
      stage1Ok: true,
      stage2Ok: true,
      stage3TaskAVerdict: 'PASS',
      stage3TaskAReason: 'OK',
      contractVersion: CV,
      goldDslHash: computeSeedFingerprint(dsl),
      attempt: 1,
      timestamp: '2026-12-09T00:00:00.000Z',
      ...opts,
    };
  }

  it('re-admits exactly the checkpointed rows a fresh run accepted (resume == fresh)', () => {
    // Fresh-run simulation: admission decisions in seed order.
    const fresh = new QueryDeduplicator();
    const freshAdmitted: string[] = [];
    for (const seed of seeds) {
      if (fresh.checkAndAdd(seed.category, queryTexts[seed.scenarioId]!).ok) {
        freshAdmitted.push(seed.scenarioId);
      }
    }
    expect(freshAdmitted).toEqual(['scn_1', 'scn_2', 'scn_4', 'scn_5']);

    // Crash after scn_2: checkpoint holds PASS rows for scn_1/scn_2, a dedup-rejected
    // FAIL row for scn_3, and a stale row for scn_5.
    const priorMap = new Map<string, CheckpointEntry>([
      ['scn_1', passEntry('scn_1', q1)],
      ['scn_2', passEntry('scn_2', q2)],
      ['scn_3', passEntry('scn_3', q3, { stage1Ok: false, stage2Ok: false, stage3TaskAVerdict: 'FAIL', stage3TaskAReason: 'FORMAT_OR_LENGTH' })],
      ['scn_5', passEntry('scn_5', 'stale', { contractVersion: 'dsl-v1-000000000000' })],
    ]);

    const resumed = new QueryDeduplicator();
    const rebuild = rebuildResumeDedupState(resumed, priorMap, seeds, CV);
    expect(rebuild.rebuilt).toBe(2);
    expect(rebuild.rejectedPriorIds).toEqual([]);

    // Continue the resumed run: scn_3 retries (same deterministic query -> rejected again,
    // as in the fresh run); scn_4 has no prior and is admitted fresh.
    const resumedAdmitted: string[] = ['scn_1', 'scn_2'];
    for (const seed of seeds.slice(2)) {
      if (rebuild.rejectedPriorIds.includes(seed.scenarioId)) continue;
      if (resumed.checkAndAdd(seed.category, queryTexts[seed.scenarioId]!).ok) {
        resumedAdmitted.push(seed.scenarioId);
      }
    }
    expect(resumedAdmitted).toEqual(freshAdmitted);
  });

  it('rebuild does NOT bypass rejection rules: golden-overlapping priors are refused', () => {
    const goldenDedup = new QueryDeduplicator({
      goldenEval: [
        {
          id: 'gold_x',
          category: 'direct',
          expected_intent: 'breeding_plan',
          user_query: q1,
          gold_dsl: dsl,
          gold_ir: { intent: 'breeding_plan', entities: {} },
        },
      ],
    });
    const priorMap = new Map<string, CheckpointEntry>([['scn_1', passEntry('scn_1', q1)]]);
    const rebuild = rebuildResumeDedupState(goldenDedup, priorMap, seeds, CV);
    expect(rebuild.rebuilt).toBe(0);
    expect(rebuild.rejectedPriorIds).toEqual(['scn_1']);
  });

  it('rebuild is deterministic: two runs over the same checkpoint yield identical state', () => {
    const priorMap = new Map<string, CheckpointEntry>([
      ['scn_1', passEntry('scn_1', q1)],
      ['scn_2', passEntry('scn_2', q2)],
    ]);
    const a = rebuildResumeDedupState(new QueryDeduplicator(), priorMap, seeds, CV);
    const b = rebuildResumeDedupState(new QueryDeduplicator(), priorMap, seeds, CV);
    expect(a).toEqual(b);
    // The rebuilt state rejects the same later duplicates a fresh admission would.
    const check = new QueryDeduplicator();
    rebuildResumeDedupState(check, priorMap, seeds, CV);
    expect(check.checkAndAdd('direct', q1).ok).toBe(false);
  });
});
