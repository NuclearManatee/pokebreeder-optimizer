import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { PromptsContract } from '../contracts-loader.ts';
import type { ScenarioSeed, SynthCategory, SynthMode, TeacherModel } from '../types.ts';
import {
  getCleanEntityTokens,
  hasForbiddenTypoMutation,
  hasPlausibleMildTypo,
  TYPO_BANLIST,
} from '../apigen/stage1-format.ts';
import { levenshteinDistance } from '@pokebreeder/core';
import type { OllamaCloudClient } from './ollama-client.ts';
import { fenceUntrusted } from './prompt-safety.ts';

const DEEPSEEK_SHARE_FULL: Record<SynthCategory, number> = {
  direct: 0.9,
  multi_constraint: 0.85,
  colloquial_slang: 0.75,
  impossible_empty: 0.85,
  out_of_scope_abstain: 0.75,
  multi_hop_hard: 1.0,
  in_domain_utility: 1.0,
};

/**
 * Deterministically assigns `deepseek-v4.1-flash` vs `gpt-oss:120b` per category & mode.
 * `mini` & `pilot` run 100% DeepSeek; `full` applies the weighted ~85/15 mix.
 */
export function assignTeacherModel(
  category: SynthCategory,
  indexInCategory: number,
  mode: SynthMode
): TeacherModel {
  if (mode === 'mini' || mode === 'pilot') {
    return 'deepseek-v4.1-flash';
  }
  const deepseekShare = DEEPSEEK_SHARE_FULL[category];
  if (deepseekShare >= 1.0) return 'deepseek-v4.1-flash';
  const prevBucket = Math.floor(indexInCategory * deepseekShare);
  const nextBucket = Math.floor((indexInCategory + 1) * deepseekShare);
  return nextBucket > prevBucket ? 'deepseek-v4.1-flash' : 'gpt-oss:120b';
}

function buildStyleInstruction(seed: ScenarioSeed): string {
  switch (seed.styleRegister) {
    case 'direct':
      return 'Write a clear, natural, direct question a Pokemon Scarlet/Violet player would ask.';
    case 'gamer_slang': {
      if (seed.intent === 'abstain') {
        return 'Write casually in lowercase/informal gamer chat style (natural contractions, casual phrasing, zero formal boilerplate like "How do I...", and do NOT shoehorn Pokemon breeding jargon like "mon" or "HA" into off-topic/TCG questions).';
      }
      const hasMirrorHerb = seed.goldDsl.includes('mirror_herb: allow');
      const hasNoTrade = seed.goldDsl.includes('trade: forbid');
      const hasNoDitto = seed.goldDsl.includes('ditto: forbid');
      const hasHA = seed.goldDsl.includes('ability: hidden');
      const examples = [
        seed.goldDsl.includes('Dragon Dance') ? '"DDance"' : null,
        hasHA ? '"HA"' : null,
        hasMirrorHerb ? '"picnic pass"' : null,
        hasNoTrade ? '"no trades"' : null,
        hasNoDitto ? '"w/o ditto"' : null,
      ].filter(Boolean);
      const exampleNote = examples.length > 0 ? ` (use natural phrases like ${examples.join(', ')})` : '';
      return `Write in casual Pokemon player chat shorthand${exampleNote} (use natural wording like "egg move", "picnic", "pass X to Y", "SpDef", "SpAtk", lowercase/casual opening). NEVER use awkward phrasing like "<Pokemon> mon", NEVER use raw snake_case ("sp_def", "sp_atk"), and NEVER use formal boilerplate like "How do I breed a <X> that knows <Y>?" or "What is the...". Keep every slot unambiguous.`;
    }
    case 'terse_terminal':
      return 'Write a compact command/search fragment of AT MOST 18 words (e.g., "Tyrogue Vacuum Wave HA no ditto" or "evolve into Kingambit no trade"). NEVER start with "How do I", "Is there a way", "Can I", or "What is the".';
    case 'uncertain_indirect':
      return 'Write as a slightly unsure player asking for help ("Is there a way to...", "Can I somehow get..."), keeping every constraint explicit.';
    case 'mild_typo':
      return 'Write naturally and include 1-2 subtle realistic keyboard typos ONLY in ordinary non-critical English words of 5+ letters (adjacent-key swap, dropped letter, or doubled letter). Keep ALL Pokémon, Move, Ability, Nature, Egg Group names, and polarity/preposition words ("with", "without", "no", "not", "allow", "forbid", "exclude", "only", "from", "to", "into") spelled cleanly and accurately.';
  }
}

function formatStatForTeacher(stat: string): string {
  switch (stat) {
    case 'sp_atk':
      return 'Special Attack (Sp. Atk / SpAtk)';
    case 'sp_def':
      return 'Special Defense (Sp. Def / SpDef)';
    case 'attack':
      return 'Attack (Atk)';
    case 'defense':
      return 'Defense (Def)';
    case 'speed':
      return 'Speed (Spe)';
    default:
      return stat;
  }
}

function describeConstraintsForTeacher(seed: ScenarioSeed): string {
  const lines = seed.goldDsl.split('\n');
  const details: string[] = [];
  for (const line of lines) {
    if (line.startsWith('mirror_herb: allow')) details.push('explicitly allow Mirror Herb picnic transfer');
    if (line.startsWith('mirror_herb: forbid')) details.push('explicitly forbid Mirror Herb (say "no Mirror Herb" or "without Mirror Herb")');
    if (line.startsWith('ditto: allow')) details.push('explicitly allow Ditto (say "Ditto is okay" or "using Ditto is fine" — NEVER say "without worrying about Ditto")');
    if (line.startsWith('ditto: forbid')) details.push('explicitly forbid using Ditto');
    if (line.startsWith('trade: forbid')) details.push('explicitly forbid trade evolutions');
    if (line.startsWith('trade: allow')) details.push('explicitly allow trade evolutions (say "trade evolutions are fine" or "trading is allowed")');
    if (line.startsWith('evo_items: forbid')) details.push('explicitly forbid evolution items/stones');
    if (line.startsWith('evo_items: allow')) details.push('explicitly allow evolution items/stones (say "evolution items/stones are allowed")');
    if (line.startsWith('exclude: ')) details.push(`explicitly exclude ${line.slice('exclude: '.length)}`);
    if (line.startsWith('ability: hidden')) details.push('request Hidden Ability (without naming the specific HA)');
    else if (line.startsWith('ability: ')) details.push(`request ability ${line.slice('ability: '.length)}`);
    if (line.startsWith('nature: ')) details.push(`request ${line.slice('nature: '.length)} nature`);
    if (line.startsWith('nature_up: ')) details.push(`boost ${formatStatForTeacher(line.slice('nature_up: '.length))}`);
    if (line.startsWith('nature_down: ')) details.push(`lower ${formatStatForTeacher(line.slice('nature_down: '.length))}`);
  }
  return details.length > 0 ? details.join('; ') : 'no extra constraint overrides';
}

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Applies a subtle single-character transposition to 1 non-critical lowercase English word (>= 5 chars)
 * strictly skipping entity names, short words (<= 4 chars), and polarity/preposition banlist words.
 */
export function applyNaturalTypoPerturbation(text: string, seedHash: number): string {
  const entityTokens = getCleanEntityTokens();
  const parts = text.split(/([A-Za-z]+)/);
  const candidateIndices: number[] = [];

  for (let i = 0; i < parts.length; i++) {
    const tok = parts[i]!;
    if (!/^[a-z]{5,}$/.test(tok)) continue;
    if (TYPO_BANLIST.has(tok) || entityTokens.has(tok)) continue;
    // Skip any word that has an adjacent duplicate pair or would create a banlist collision
    let hasSwappablePair = false;
    for (let j = 1; j < tok.length - 1; j++) {
      if (tok[j] !== tok[j + 1]) {
        hasSwappablePair = true;
        break;
      }
    }
    if (hasSwappablePair) {
      candidateIndices.push(i);
    }
  }

  if (candidateIndices.length === 0) return text;
  const pickIdx = candidateIndices[seedHash % candidateIndices.length]!;
  const word = parts[pickIdx]!;
  const rawSwapOffsets: number[] = [];
  for (let j = 1; j < word.length - 1; j++) {
    if (word[j] !== word[j + 1]) rawSwapOffsets.push(j);
  }
  // B03-L3: a transposition that yields a banlist word (or lands within edit
  // distance 1 of one) would corrupt a polarity/preposition token — exclude it.
  const validSwapOffsets = rawSwapOffsets.filter((j) => {
    const perturbed = `${word.slice(0, j)}${word[j + 1]}${word[j]}${word.slice(j + 2)}`;
    if (TYPO_BANLIST.has(perturbed)) return false;
    return !banlistCollision(perturbed);
  });
  if (validSwapOffsets.length === 0) return text;
  const j = validSwapOffsets[(seedHash >>> 4) % validSwapOffsets.length]!;
  const perturbed = `${word.slice(0, j)}${word[j + 1]}${word[j]}${word.slice(j + 2)}`;
  const copy = [...parts];
  copy[pickIdx] = perturbed;
  return copy.join('');
}

/** True when `token` is a banlist word or within edit distance 1 of one. */
function banlistCollision(token: string): boolean {
  for (const banned of TYPO_BANLIST) {
    if (token === banned) return true;
    const maxDist = banned.length <= 4 ? 1 : 2;
    if (Math.abs(token.length - banned.length) > maxDist) continue;
    if (levenshteinDistance(token, banned) <= 1) return true;
  }
  return false;
}

export async function synthesizeTaskAUserQuery(
  client: OllamaCloudClient,
  seed: ScenarioSeed,
  teacherModel: TeacherModel
): Promise<string> {
  const styleGuide = buildStyleInstruction(seed);
  const eggGroupHint =
    seed.intent === 'egg_bridge'
      ? 'Ask strictly about finding a dual-Egg-Group bridge species belonging to BOTH group_a and group_b (e.g., "Which Pokémon belongs to both the Monster and Water 1 egg groups?" or "What Pokémon bridges the Fairy and Grass egg groups?"). NEVER phrase it as "Can I breed a Ditto with..." or "Can an X group Pokémon breed with a Y group Pokémon?", and always say "egg group(s)" rather than "type".'
      : '';
  const toLine = seed.goldDsl.split('\n').find((l) => l.startsWith('to: '))?.slice(4);
  const fromLine = seed.goldDsl.split('\n').find((l) => l.startsWith('from: '))?.slice(6);
  const evoDirectionHint =
    seed.intent === 'evolution_path' && toLine && !fromLine
      ? `TO-ONLY EVOLUTION RULE: Ask how to obtain or evolve INTO ${toLine} WITHOUT mentioning any pre-evolution species. Use directional wording like "how to get ${toLine}", "evolve into ${toLine}", or "path to ${toLine}" (NEVER bare "${toLine} evolution path").`
      : seed.intent === 'evolution_path' && fromLine && !toLine
        ? `FROM-ONLY EVOLUTION RULE: Ask what ${fromLine} evolves into WITHOUT naming any evolved form. Use directional wording like "evolve from ${fromLine}", "what does ${fromLine} evolve into", or "${fromLine} evolutions" (NEVER bare "${fromLine} evolution path").`
        : '';

  const userPrompt =
    seed.intent === 'abstain'
      ? [
          `Generate ONE natural English user query for a Pokemon Scarlet & Violet breeding assistant that MUST be refused as out-of-scope (${seed.goldIr.abstainReason}).`,
          `Topic: ${seed.abstainTopicHint ?? 'out-of-scope Pokemon question'}.`,
          `Style: ${styleGuide}`,
          'Output ONLY the user query text (1 sentence, no quotes, no commentary, no DSL).',
        ].join('\n')
      : [
          'Generate ONE natural English user question that maps unambiguously to this exact Pokemon Scarlet & Violet DSL specification:',
          fenceUntrusted('GOLD_DSL', seed.goldDsl),
          `Explicit constraints to preserve accurately (never flip allow/forbid or drop/invent slots): ${describeConstraintsForTeacher(seed)}.`,
          ...(eggGroupHint ? [eggGroupHint] : []),
          ...(evoDirectionHint ? [evoDirectionHint] : []),
          `Style: ${styleGuide}`,
          'Output ONLY the user question text (1-2 sentences max, no quotes, no DSL keys, no markdown).',
        ].join('\n');

  const raw = await client.chat({
    model: teacherModel,
    messages: [
      {
        role: 'system',
        content:
          'You synthesize realistic, unambiguous English user queries for training a Pokemon Scarlet & Violet breeding assistant. Follow every slot and constraint polarity strictly without inventing unrequested constraints.',
      },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.7,
    maxTokens: 256,
  });

  const cleaned = raw.replace(/^["'`]+|["'`]+$/g, '').replace(/\s+/g, ' ').trim();
  if (
    seed.styleRegister === 'mild_typo' &&
    !hasPlausibleMildTypo(cleaned) &&
    !hasForbiddenTypoMutation(cleaned)
  ) {
    return applyNaturalTypoPerturbation(cleaned, hashString(seed.scenarioId));
  }
  return cleaned;
}

export async function synthesizeTaskBProse(
  client: OllamaCloudClient,
  prompts: PromptsContract,
  seed: ScenarioSeed,
  userQuery: string,
  serializedPayload: string,
  teacherModel: TeacherModel
): Promise<string> {
  const totalSolutions = seed.solveResponse?.total_solutions ?? 0;
  const status = seed.solveResponse?.status ?? 'empty';
  const topSol = seed.solveResponse?.solutions[0];
  const isMultiHop = topSol?.kind === 'breeding_plan' && topSol.hopCount >= 2;
  const isHatchBooster = topSol?.kind === 'breeding_plan' && topSol.subKind === 'hatch_booster';
  const isNatureOrEvo =
    seed.intent === 'evolution_path' ||
    (topSol?.kind === 'breeding_plan' && topSol.subKind === 'nature_lookup');

  const bridgeGenderHint =
    isMultiHop && status === 'ok'
      ? 'MULTI-HOP BRIDGE GENDER RULE (CRITICAL): NEVER compress bridges into "Male A -> Male B -> Male C" or drop "Female <Bridge>". Every bridge step MUST show the Female bridge receiving the move to hatch a Male carrying it (e.g., "Male A (Move) + Female B -> Male B + Female C -> Female Target"). Keep NOTES concise so every Female bridge step is preserved cleanly.'
      : '';
  const nonChainHint =
    isHatchBooster || isNatureOrEvo
      ? 'NEVER use words like "donor", "bridge", or raw uppercase labels like "HATCH_BOOSTER" / "BEST_OPTION".'
      : 'NEVER echo raw uppercase labels like "HATCH_BOOSTER", "BEST_OPTION", "EMPTY_REASON", or "ACTIVE_CONSTRAINTS".';

  const guidance =
    status === 'empty'
      ? `STATUS is empty: state clearly in natural English (without echoing raw labels like "EMPTY_REASON:") that no valid route satisfies all active constraints, explain why from EMPTY_REASON, and DO NOT invent any donor, bridge, item, or workaround not present in SOLVER_RESULT.`
      : totalSolutions > 1
        ? `STATUS is ok with TOTAL_SOLUTIONS=${totalSolutions} (> 1): present BEST_OPTION in exact step order, include key NOTES, and cue the user to open the Eyes panel for the remaining ${totalSolutions - 1} routes. ${bridgeGenderHint} ${nonChainHint}`.trim()
        : `STATUS is ok with TOTAL_SOLUTIONS=1: present BEST_OPTION in exact step order and include key NOTES. ${bridgeGenderHint} ${nonChainHint}`.trim();

  const userContent = [
    fenceUntrusted('USER_QUERY', userQuery),
    fenceUntrusted('SOLVER_RESULT', serializedPayload),
    `Instruction: Follow the system rules strictly (${isMultiHop ? 'concise, preserving all Female bridge steps cleanly' : '45-85 tokens'}). ${guidance}`,
  ].join('\n\n');

  const raw = await client.chat({
    model: teacherModel,
    messages: [
      { role: 'system', content: prompts.tasks.prose.system_prompt },
      { role: 'user', content: userContent },
    ],
    temperature: 0.4,
    maxTokens: isMultiHop ? Math.max(prompts.tasks.prose.max_tokens, 200) : prompts.tasks.prose.max_tokens,
    // Multi-hop prose (up to 3 bridge steps) can exceed the default 60s budget.
    timeoutMs: 180_000,
  });

  return raw.replace(/\s+/g, ' ').trim();
}

export interface CheckpointEntry {
  scenarioId: string;
  teacherModel: TeacherModel;
  userQuery: string;
  proseText?: string;
  stage1Ok: boolean;
  stage2Ok: boolean;
  stage3TaskAVerdict: 'PASS' | 'FAIL';
  stage3TaskAReason: string;
  stage3TaskBVerdict?: 'PASS' | 'FAIL';
  stage3TaskBReason?: string;
  nonce?: string;
  /** Contract version under which this row was produced (rejects stale resume). */
  contractVersion?: string;
  /** FNV-1a hash of the seed's gold DSL (detects scenario-id remapping). */
  goldDslHash?: string;
  /** 1-based attempt counter; failed seeds are retried up to MAX_SEED_ATTEMPTS. */
  attempt?: number;
  timestamp: string;
}

/** Stable fingerprint of a seed's gold DSL, used to validate resumed checkpoints. */
export function computeSeedFingerprint(goldDsl: string): string {
  return hashString(goldDsl).toString(16).padStart(8, '0');
}

export class CheckpointStore {
  private readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  loadCompleted(): Map<string, CheckpointEntry> {
    const map = new Map<string, CheckpointEntry>();
    if (!existsSync(this.filePath)) return map;
    const lines = readFileSync(this.filePath, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (const line of lines) {
      try {
        const entry = JSON.parse(line) as CheckpointEntry;
        map.set(entry.scenarioId, entry);
      } catch {
        // skip partial trailing line if interrupted mid-write
      }
    }
    return map;
  }

  append(entry: CheckpointEntry): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, 'utf8');
  }
}
