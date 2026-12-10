import type { JudgeReasonCode, JudgeVerdict, ScenarioSeed, TeacherModel } from '../types.ts';
import type { OllamaCloudClient } from '../llm/ollama-client.ts';
import { fenceUntrusted } from '../llm/prompt-safety.ts';

export const JUDGE_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'reason_code', 'notes'],
  properties: {
    verdict: { type: 'string', enum: ['PASS', 'FAIL'] },
    reason_code: {
      type: 'string',
      enum: [
        'OK',
        'SLOT_MISMATCH',
        'NEGATION_FLIP',
        'SPURIOUS_CONSTRAINT',
        'ROLE_INVERSION',
        'EMPTY_HALLUCINATION',
        'NOTE_OMISSION',
        'FORMAT_OR_LENGTH',
      ],
    },
    notes: { type: 'string', maxLength: 160 },
  },
};

const VALID_REASON_CODES = new Set<JudgeReasonCode>([
  'OK',
  'SLOT_MISMATCH',
  'NEGATION_FLIP',
  'SPURIOUS_CONSTRAINT',
  'ROLE_INVERSION',
  'EMPTY_HALLUCINATION',
  'NOTE_OMISSION',
  'FORMAT_OR_LENGTH',
]);

export function parseAndValidateJudgeResponse(raw: string): JudgeVerdict {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  const obj = JSON.parse(cleaned) as Partial<JudgeVerdict>;

  if (obj.verdict !== 'PASS' && obj.verdict !== 'FAIL') {
    throw new Error(`Invalid judge verdict: "${String(obj.verdict)}"`);
  }
  if (!obj.reason_code || !VALID_REASON_CODES.has(obj.reason_code)) {
    throw new Error(`Invalid judge reason_code: "${String(obj.reason_code)}"`);
  }
  if (obj.verdict === 'PASS' && obj.reason_code !== 'OK') {
    throw new Error(`Inconsistent judge output: verdict=PASS with reason_code=${obj.reason_code}`);
  }
  if (obj.verdict === 'FAIL' && obj.reason_code === 'OK') {
    throw new Error('Inconsistent judge output: verdict=FAIL with reason_code=OK');
  }

  return {
    verdict: obj.verdict,
    reason_code: obj.reason_code,
    notes: typeof obj.notes === 'string' ? obj.notes.slice(0, 160) : '',
  };
}

async function runHostileJudgePrompt(
  client: OllamaCloudClient,
  prompt: string
): Promise<JudgeVerdict> {
  let lastErr: unknown;
  for (let retry = 0; retry <= 2; retry++) {
    // Operational failures (auth/quota/off-peak/transport) must propagate from
    // `client.chat` and abort the run: swallowing them as a FAIL verdict would
    // checkpoint that FAIL forever and silently burn the whole seed pool.
    const raw = await client.chat({
      model: 'gemma4',
      messages: [
        {
          role: 'system',
          content:
            'You are a strict cross-family APIGen verifier for Pokemon Scarlet & Violet breeding data. Return strictly valid JSON matching the schema. Set verdict="PASS" ONLY when reason_code="OK".',
        },
        { role: 'user', content: prompt },
      ],
      temperature: 0,
      format: JUDGE_OUTPUT_SCHEMA,
      // 256 was too tight: a verbose verdict got truncated mid-JSON, which was
      // then retried and finally recorded as a bogus FORMAT_OR_LENGTH FAIL.
      maxTokens: 512,
    });
    try {
      return parseAndValidateJudgeResponse(raw);
    } catch (err) {
      // Only malformed/inconsistent judge output is retried and finally FAILed.
      lastErr = err;
    }
  }
  return {
    verdict: 'FAIL',
    reason_code: 'FORMAT_OR_LENGTH',
    notes: `Malformed judge output after retries: ${
      lastErr instanceof Error ? lastErr.message.slice(0, 100) : 'parse error'
    }`,
  };
}

/**
 * Stage 3 (`gemma4` cross-family hostile judge) for Task A:
 * checks Paraphrase <-> Gold DSL semantic equivalence.
 */
export async function judgeTaskAWithGemma4(
  client: OllamaCloudClient,
  seed: ScenarioSeed,
  userQuery: string
): Promise<JudgeVerdict> {
  const prompt =
    seed.intent === 'abstain'
      ? [
          'Audit this out-of-scope abstention pair:',
          fenceUntrusted('USER_QUERY', userQuery),
          fenceUntrusted('GOLD_DSL', seed.goldDsl),
          'Criteria:',
          '1. USER_QUERY must clearly belong to the out-of-scope abstain reason (battle_stats, unsupported_gen, multi_move, or off_topic).',
          '2. USER_QUERY must NOT be a valid in-domain single-move Gen 9 breeding/evolution/egg-bridge query.',
          'Return JSON {verdict, reason_code, notes}.',
        ].join('\n')
      : [
          'Audit this English query <-> Gold DSL pair for strict equivalence:',
          fenceUntrusted('USER_QUERY', userQuery),
          fenceUntrusted('GOLD_DSL', seed.goldDsl),
          'Defaults when omitted in GOLD_DSL: mirror_herb=forbid, ditto=allow, trade=allow, evo_items=allow (explicit reverse keys like ditto: allow, mirror_herb: forbid, trade: allow, or evo_items: allow are valid when USER_QUERY explicitly states them).',
          'Criteria (fail immediately on any violation):',
          '1. SLOT_MISMATCH: missing or wrong target/partner/move/ability/nature/from/to/egg_groups. If USER_QUERY mentions ANY target evolution (e.g. "into Victreebel", "evolve X to Y"), move, ability, nature, partner, excluded species, or constraint missing from GOLD_DSL, FAIL immediately with SLOT_MISMATCH. For intent="egg_bridge", USER_QUERY must ask about a dual-Egg-Group bridge species; FAIL with SLOT_MISMATCH if phrased as breeding Ditto directly with an Egg Group or asking whether two Egg Groups can breed.',
          '2. NEGATION_FLIP: inverted mirror_herb/ditto/trade/evo_items/exclude polarity (or donor<->target swap).',
          '3. SPURIOUS_CONSTRAINT: USER_QUERY requests extra constraints absent from GOLD_DSL, or GOLD_DSL has constraints not implied by USER_QUERY.',
          '4. Note: mild casual slang/typos in USER_QUERY are allowed if intent and all constraints remain clear.',
          'Return JSON {verdict, reason_code, notes}.',
        ].join('\n');

  return runHostileJudgePrompt(client, prompt);
}

/**
 * Stage 3 (`gemma4` cross-family hostile judge) for Task B:
 * checks Prose <-> BrainTop1Payload faithfulness.
 */
export async function judgeTaskBWithGemma4(
  client: OllamaCloudClient,
  seed: ScenarioSeed,
  userQuery: string,
  serializedPayload: string,
  prose: string
): Promise<JudgeVerdict> {
  const totalSolutions = seed.solveResponse?.total_solutions ?? 0;
  const status = seed.solveResponse?.status ?? 'empty';
  const topSol = seed.solveResponse?.solutions[0];
  const isMultiHop = topSol?.kind === 'breeding_plan' && topSol.hopCount >= 2;
  const prompt = [
    'Audit this Task B assistant prose against the verified SOLVER_RESULT payload:',
    fenceUntrusted('USER_QUERY', userQuery),
    fenceUntrusted('SOLVER_RESULT', serializedPayload),
    fenceUntrusted('ASSISTANT_PROSE', prose),
    'Criteria (fail immediately on any violation):',
    status === 'empty'
      ? '1. EMPTY_ROLE_CHECK: On status=empty, do NOT falsely flag gender/role errors unless prose invents a breeding route, donor, or female mother not in SOLVER_RESULT.'
      : isMultiHop
        ? '1. ROLE_INVERSION: donor -> bridge -> target order or gender roles inverted. Every bridge step in SOLVER_RESULT must preserve Female <Bridge> (FAIL if compressed to "Male A -> Male B -> Male C" or Female bridge omitted).'
        : '1. ROLE_INVERSION: donor -> bridge -> target order or gender roles inverted. If status=ok and the breedable parent is male-only or genderless (requires Ditto), FAIL immediately if prose calls it a "mother" or female parent, attributes an offspring HA name to a differently-named parent HA, or ignores allow_ditto=false.',
    status === 'empty'
      ? '2. EMPTY_HALLUCINATION: STATUS is empty; prose must state no valid route satisfies all active constraints and must NOT invent any donor, bridge, item, stone, or workaround.'
      : '2. SLOT_MISMATCH / EMPTY_HALLUCINATION: species, moves, abilities, or constraints contradict SOLVER_RESULT.',
    totalSolutions > 1 && status === 'ok'
      ? '3. NOTE_OMISSION: missing critical NOTES (HA 60%, Everstone vs Mints, regional Everstone, Light Ball, hatch steps) OR missing cue to open the Eyes panel for remaining solutions.'
      : '3. NOTE_OMISSION: missing critical NOTES from SOLVER_RESULT (HA 60%, Everstone vs Mints, regional Everstone, Light Ball, hatch steps) — and FAIL if prose tells user to open Eyes panel when TOTAL_SOLUTIONS <= 1.',
    `4. FORMAT_OR_LENGTH: bloated (${isMultiHop ? '>155 words' : '>110 words'}), too terse (<12 words), contains raw XML/DSL tags, echoes uppercase headers (HATCH_BOOSTER/BEST_OPTION), or leaks raw PokéAPI slugs.`,
    'Return JSON {verdict, reason_code, notes}.',
  ].join('\n');

  return runHostileJudgePrompt(client, prompt);
}

export interface TeacherTelemetry {
  attempted: number;
  passed: number;
  failed: number;
  passRate: number;
  reasonCodes: Record<string, number>;
}

export class JudgeTelemetryTracker {
  private readonly byTeacher = new Map<
    TeacherModel,
    { attempted: number; passed: number; reasonCodes: Record<string, number> }
  >();

  record(teacher: TeacherModel, verdict: JudgeVerdict): void {
    const entry = this.byTeacher.get(teacher) ?? {
      attempted: 0,
      passed: 0,
      reasonCodes: {},
    };
    entry.attempted++;
    if (verdict.verdict === 'PASS') entry.passed++;
    entry.reasonCodes[verdict.reason_code] = (entry.reasonCodes[verdict.reason_code] ?? 0) + 1;
    this.byTeacher.set(teacher, entry);
  }

  summary(): Record<string, TeacherTelemetry> {
    const out: Record<string, TeacherTelemetry> = {};
    for (const [teacher, entry] of this.byTeacher.entries()) {
      out[teacher] = {
        attempted: entry.attempted,
        passed: entry.passed,
        failed: entry.attempted - entry.passed,
        passRate: entry.attempted === 0 ? 0 : Number((entry.passed / entry.attempted).toFixed(4)),
        reasonCodes: entry.reasonCodes,
      };
    }
    return out;
  }
}
