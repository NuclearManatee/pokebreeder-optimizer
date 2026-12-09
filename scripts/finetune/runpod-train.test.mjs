import { describe, expect, it } from 'vitest';
import { loadPinnedRequirements, parseFinetuneArgs } from './runpod-train.mjs';

describe('scripts/finetune/runpod-train CLI args', () => {
  it('defaults to pilot dataset and selects artifacts/datasets/{pilot,full} via --dataset', () => {
    const def = parseFinetuneArgs([]);
    expect(def.dataset).toBe('pilot');
    expect(def.dataDir).toBe('artifacts/datasets/pilot');
    expect(def.step).toBe('all');

    const full = parseFinetuneArgs(['--dataset', 'full', '--export-q3-k-m', '1']);
    expect(full.dataset).toBe('full');
    expect(full.dataDir).toBe('artifacts/datasets/full');
    expect(full.exportQ3KM).toBe('1');

    const eq = parseFinetuneArgs(['--dataset=full', '--step=run', '--disable-stage2-qat']);
    expect(eq.dataset).toBe('full');
    expect(eq.step).toBe('run');
    expect(eq.disableStage2Qat).toBe(true);
  });

  it('rejects invalid datasets, conflicting flags, and unknown options', () => {
    expect(() => parseFinetuneArgs(['--dataset', 'mini'])).toThrow(/Invalid --dataset/);
    expect(() => parseFinetuneArgs(['--dataset', 'pilot', '--mode', 'full'])).toThrow(/Conflicting/);
    expect(() => parseFinetuneArgs(['--step', 'bogus'])).toThrow(/Invalid --step/);
    expect(() => parseFinetuneArgs(['--bogus'])).toThrow(/Unknown option/);
  });

  it('loads pinned training requirements directly from ml/requirements-training.txt without unsloth', () => {
    const reqs = loadPinnedRequirements(process.cwd());
    expect(reqs.length).toBeGreaterThanOrEqual(10);
    expect(reqs.some((r) => r.startsWith('transformers=='))).toBe(true);
    expect(reqs.some((r) => /unsloth/i.test(r))).toBe(false);
  });
});
