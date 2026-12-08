import type { AllowedModel, JudgeModel, TeacherModel } from '../types.ts';

export const OFFPEAK_EXIT_CODE = 75;

const ALLOWED_MODEL_SET = new Set<string>([
  'deepseek-v4.1-flash',
  'gpt-oss:120b',
  'gemma4',
]);

const PROHIBITED_MODEL_SET = new Set<string>(['glm-5.4', 'glm-5.3']);

/** DeepSeek peak window: Mon–Fri 11:50–18:05 UTC (includes 10m pre + 5m post buffer). */
const PEAK_START_UTC_MIN = 11 * 60 + 50; // 710
const PEAK_END_UTC_MIN = 18 * 60 + 5; // 1085

export class ProhibitedModelError extends Error {
  readonly model: string;

  constructor(model: string) {
    super(
      `Prohibited or unapproved model "${model}". Allowed permissive models: deepseek-v4.1-flash (MIT), gpt-oss:120b (Apache-2.0), gemma4 (Apache-2.0).`
    );
    this.name = 'ProhibitedModelError';
    this.model = model;
  }
}

export class OffPeakBlockedError extends Error {
  readonly exitCode = OFFPEAK_EXIT_CODE;
  readonly model: string;
  readonly utcTimestamp: string;

  constructor(model: string, now: Date) {
    super(
      `DeepSeek off-peak guard blocked "${model}" at ${now.toISOString()} (Mon–Fri 11:50–18:05 UTC blocked; pass --wait-offpeak or run off-peak).`
    );
    this.name = 'OffPeakBlockedError';
    this.model = model;
    this.utcTimestamp = now.toISOString();
  }
}

export function assertModelAllowed(model: string): asserts model is AllowedModel {
  if (PROHIBITED_MODEL_SET.has(model) || !ALLOWED_MODEL_SET.has(model)) {
    throw new ProhibitedModelError(model);
  }
}

export function isTeacherModel(model: string): model is TeacherModel {
  return model === 'deepseek-v4.1-flash' || model === 'gpt-oss:120b';
}

export function isJudgeModel(model: string): model is JudgeModel {
  return model === 'gemma4';
}

/**
 * Returns `true` when `now` falls inside the blocked Mon–Fri 11:50–18:05 UTC window.
 * Uses strictly UTC clock getters (`getUTCDay`, `getUTCHours`, `getUTCMinutes`).
 */
export function isDeepSeekPeakUtc(now: Date = new Date()): boolean {
  const utcDay = now.getUTCDay(); // 0 = Sun, 1..5 = Mon..Fri, 6 = Sat
  if (utcDay === 0 || utcDay === 6) {
    return false;
  }
  const utcMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  return utcMinutes >= PEAK_START_UTC_MIN && utcMinutes < PEAK_END_UTC_MIN;
}

/**
 * Computes milliseconds until the end of the current Mon–Fri peak block (`18:05:00.000 UTC`).
 * Returns `0` if currently off-peak.
 */
export function msUntilNextOffPeakUtc(now: Date = new Date()): number {
  if (!isDeepSeekPeakUtc(now)) {
    return 0;
  }
  const target = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    18,
    5,
    0,
    0
  );
  return Math.max(0, target - now.getTime());
}

export interface GuardDecision {
  allowed: boolean;
  reason?: string;
  waitMs: number;
}

export function evaluateOffPeakGuard(
  model: string,
  options: { allowPeak?: boolean; now?: Date } = {}
): GuardDecision {
  assertModelAllowed(model);
  if (model !== 'deepseek-v4.1-flash') {
    return { allowed: true, waitMs: 0 };
  }
  if (options.allowPeak) {
    return { allowed: true, waitMs: 0 };
  }
  const now = options.now ?? new Date();
  if (isDeepSeekPeakUtc(now)) {
    return {
      allowed: false,
      reason: `Blocked Mon–Fri 11:50–18:05 UTC window at ${now.toISOString()}`,
      waitMs: msUntilNextOffPeakUtc(now),
    };
  }
  return { allowed: true, waitMs: 0 };
}
