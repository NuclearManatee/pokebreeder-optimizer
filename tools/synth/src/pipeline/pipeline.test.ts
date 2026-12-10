import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadContracts, resolveRepoRoot } from '../contracts-loader.ts';
import type { DatasetRow } from '../types.ts';
import {
  buildImatrixCalibrationLines,
  exportDatasetArtifacts,
  parseImatrixCalibrationBlocks,
  validateDatasetSplits,
} from './exporter.ts';
import {
  AdmissionQueue,
  buildStratifiedAuditSamples,
  parseCliArgs,
  resolveQuotaOutcome,
  type AuditSampleEntry,
} from './cli.ts';
import { splitGroupedRows } from './splitter.ts';
import { getQuotaTarget } from '../sampler/program-first.ts';
import { CheckpointStore, computeSeedFingerprint } from '../llm/teacher-router.ts';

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
