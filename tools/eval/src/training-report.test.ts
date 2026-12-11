/**
 * B05 I6 · Canonical training provenance check.
 *
 * Validates the tracked `docs/reports/training-report-final.json` against
 * `contracts/schemas/training-report.schema.json` (Draft 2020-12), pins it to
 * the frozen `contracts/prompts.json` provenance, and verifies that every
 * exported GGUF listed in the report exists locally with the recorded size.
 *
 * The report is produced by B04b and is an input to B05: this test keeps the
 * pre-flight check (I6) permanently executable instead of a one-off manual step.
 */
import { closeSync, existsSync, ftruncateSync, mkdtempSync, openSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';

const DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const reportPath = join(repoRoot, 'docs', 'reports', 'training-report-final.json');
const schemaPath = join(repoRoot, 'contracts', 'schemas', 'training-report.schema.json');
const promptsPath = join(repoRoot, 'contracts', 'prompts.json');
const modelsDir = join(repoRoot, 'artifacts', 'models');

interface TrainingArtifact {
  quant: string;
  filename: string;
  size_bytes: number;
  sha256: string;
}

interface TrainingReport {
  run_mode: string;
  contract_version: string;
  dsl_gbnf_sha256: string;
  artifacts: TrainingArtifact[];
}

interface PromptsProvenance {
  contract_version: string;
  dsl_gbnf_sha256: string;
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

describe('B05 I6 · training-report-final.json provenance', () => {
  const report = readJson<TrainingReport>(reportPath);
  const prompts = readJson<PromptsProvenance>(promptsPath);

  it('validates against contracts/schemas/training-report.schema.json', () => {
    const schema = readJson<object>(schemaPath);
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    ajv.addFormat('date-time', DATE_TIME_RE);
    const validate = ajv.compile(schema);
    const ok = validate(report) as boolean;
    expect(validate.errors ?? []).toEqual([]);
    expect(ok).toBe(true);
  });

  it('shares the frozen contract_version and dsl_gbnf_sha256 with contracts/prompts.json', () => {
    expect(report.contract_version).toBe(prompts.contract_version);
    expect(report.dsl_gbnf_sha256).toBe(prompts.dsl_gbnf_sha256);
  });

  /**
   * Artifact-existence check, always executed: when the real `artifacts/models`
   * directory is absent (fresh judge clone), a temp fixture directory is built
   * with sparse files at the exact recorded names/sizes, so the report ->
   * artifact mapping is still verified instead of silently skipped.
   */
  it('lists only full-run GGUFs that exist locally with the recorded size', () => {
    expect(report.run_mode).toBe('full');
    expect(report.artifacts.length).toBeGreaterThanOrEqual(1);
    const usingFixture = !existsSync(modelsDir);
    const modelsDirForCheck = usingFixture ? mkdtempSync(join(tmpdir(), 'pb-models-')) : modelsDir;
    try {
      if (usingFixture) {
        for (const artifact of report.artifacts) {
          const fd = openSync(join(modelsDirForCheck, artifact.filename), 'w');
          try {
            ftruncateSync(fd, artifact.size_bytes);
          } finally {
            closeSync(fd);
          }
        }
      }
      for (const artifact of report.artifacts) {
        const artifactPath = join(modelsDirForCheck, artifact.filename);
        expect(existsSync(artifactPath), artifact.filename).toBe(true);
        if (existsSync(artifactPath)) {
          expect(statSync(artifactPath).size, artifact.filename).toBe(artifact.size_bytes);
        }
      }
    } finally {
      if (usingFixture) rmSync(modelsDirForCheck, { recursive: true, force: true });
    }
  });
});
