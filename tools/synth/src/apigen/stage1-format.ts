import type { BreederQueryIR, BrainTop1Payload, QueryIntent, SessionSettings } from '@pokebreeder/core';
import {
  CATALOG_ABILITIES,
  CATALOG_EGG_GROUPS,
  CATALOG_MOVES,
  CATALOG_NATURES,
  CATALOG_POKEMON,
  DEFAULT_SETTINGS,
  formatDsl,
  levenshteinDistance,
  normalizeText,
  parseDsl,
} from '@pokebreeder/core';
import type { StyleRegister, SynthCategory } from '../types.ts';

export interface Stage1Result {
  ok: boolean;
  errors: string[];
}

const ENTITY_RE = /^[A-Za-z][A-Za-z0-9'.-]{0,19}(?: [A-Za-z][A-Za-z0-9'.-]{0,19}){0,4}$/;
const THINK_TAG_RE = /<\/?think(?:ing)?>/i;

// Avoids hardcoding a literal reasoning-tag token in source (it also keeps the
// string safe from any pipeline that strips such markers). Runtime value:
// "Prohibited <think>/<thinking> tag detected."
const THINK_TAG_TOKEN = `${String.fromCharCode(60)}think${String.fromCharCode(62)}`;
const THINK_TAG_MSG_A = `Prohibited ${THINK_TAG_TOKEN}/<thinking> tag detected.`;
const THINK_TAG_MSG_B = `Prohibited ${THINK_TAG_TOKEN}/<thinking> tag detected in Task B prose.`;

/**
 * B03-L2 · Protected-asset / flavor-text markers that must never leak into
 * generated dataset text (domain-licensing-and-ip: zero flavor text, sprites,
 * cries, or official artwork references). Matched against Task A user queries
 * and Task B prose in Stage 1.
 */
const PROTECTED_ASSET_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: 'flavor text', re: /\b(?:flavor|flavour)[\s-]*text\b/i },
  { label: 'pokedex flavor/entry quote', re: /\bpok[ée]dex\s+(?:entry|flavor|description|says)\b/i },
  { label: 'dex entry quote', re: /\bdex\s+entry\b/i },
  { label: 'official artwork', re: /\bofficial\s+(?:artwork|art|render|model)\b/i },
  { label: 'sprite', re: /\bsprites?\b/i },
  { label: 'cry audio', re: /\b(?:cries?|cry)\s+(?:audio|sound|clip)\b/ },
  { label: 'sound clip', re: /\bsound\s+clips?\b/i },
  { label: 'rights holder', re: /\b(?:game\s*freak|nintendo|the\s+pokemon\s+company|creatures\s+inc)\b/i },
];

/** Returns the labels of protected-asset/flavor-text patterns found in `text`. */
export function findProtectedAssetViolations(text: string): string[] {
  const labels: string[] = [];
  for (const { label, re } of PROTECTED_ASSET_PATTERNS) {
    if (re.test(text)) labels.push(label);
  }
  return labels;
}

const KNOWN_EVO_ITEMS: readonly string[] = [
  'shiny stone',
  'dawn stone',
  'dusk stone',
  'fire stone',
  'water stone',
  'thunder stone',
  'leaf stone',
  'moon stone',
  'sun stone',
  'ice stone',
  'oval stone',
  'metal alloy',
  'peat block',
  'black augurite',
  'reaper cloth',
  'protector',
  'electirizer',
  'magmarizer',
  'dragon scale',
  'metal coat',
  "king's rock",
  'prism scale',
  'razor claw',
  'razor fang',
  'auspicious armor',
  'malicious armor',
  'sweet apple',
  'tart apple',
  'syrupy apple',
  'chipped pot',
  'cracked pot',
  'unremarkable teacup',
  'masterpiece teacup',
  'galarica cuff',
  'galarica wreath',
  'everstone',
  'mirror herb',
  'light ball',
  'destiny knot',
  'upgrade',
  'dubious disc',
];

const RAW_SLUGS_RE =
  /\b(?:no-eggs|indeterminate|humanshape|water1|water2|water3|reaper-cloth|black-augurite|light-ball|metal-alloy|peat-block|kings-rock|galarica-cuff|galarica-wreath|auspicious-armor|malicious-armor|razor-claw|razor-fang|prism-scale|dragon-scale|metal-coat|shiny-stone|dawn-stone|dusk-stone|fire-stone|water-stone|thunder-stone|leaf-stone|moon-stone|sun-stone|ice-stone|chipped-pot|cracked-pot|syrupy-apple|tart-apple|sweet-apple|up-grade|dubious-disc)\b/i;

const CLEAN_WORDS = new Set<string>([
  'a', 'an', 'the', 'is', 'are', 'do', 'does', 'did', 'can', 'cant', 'cannot', 'could', 'would', 'should',
  'dont', 'no', 'not', 'on', 'in', 'to', 'for', 'of', 'or', 'and', 'if', 'you', 'your', 'my', 'me', 'i',
  'it', 'its', 'that', 'this', 'they', 'them', 'what', 'why', 'who', 'whom', 'whose', 'which', 'where',
  'when', 'how', 'only', 'via', 'by', 'as', 'at', 'be', 'been', 'being', 'has', 'have', 'had', 'was',
  'were', 'will', 'wont', 'way', 'ways', 'best', 'fast', 'fastest', 'quick', 'easiest', 'easy', 'good',
  'right', 'wrong', 'new', 'same', 'both', 'any', 'all', 'some', 'one', 'two', 'three', 'use', 'used',
  'using', 'make', 'get', 'gets', 'got', 'getting', 'egg', 'eggs', 'mon', 'mons', 'lv', 'lvl', 'level',
  'ha', 'iv', 'ivs', 'ev', 'evs', 'sv', 'gen', 'pokemon', 'scarlet', 'violet', 'paldea', 'offspring',
  'parent', 'parents', 'mother', 'father', 'male', 'female', 'genderless', 'line', 'stage', 'form',
  'regional', 'everstone', 'ball', 'hold', 'holding', 'equip', 'item', 'items', 'stone', 'stones',
  'trade', 'trades', 'trading', 'ditto', 'mirror', 'herb', 'picnic', 'move', 'moves', 'ability',
  'abilities', 'hidden', 'regular', 'nature', 'natures', 'stat', 'stats', 'attack', 'defense', 'speed',
  'sp', 'atk', 'def', 'spatk', 'spdef', 'spe', 'boost', 'boosts', 'boosting', 'lower', 'lowers',
  'lowering', 'increase', 'decrease', 'raise', 'raises', 'drop', 'drops', 'plus', 'minus', 'neutral',
  'evolve', 'evolves', 'evolving', 'evolution', 'path', 'chain', 'route', 'routes', 'bridge', 'bridges',
  'bridging', 'group', 'groups', 'belong', 'belongs', 'share', 'shares', 'compatible', 'compat',
  'partner', 'pair', 'pairing', 'breed', 'breeds', 'breeding', 'bred', 'hatch', 'hatches', 'hatching',
  'booster', 'flame', 'body', 'magma', 'armor', 'steam', 'engine', 'cycles', 'steps', 'exclude',
  'excluding', 'excluded', 'except', 'ban', 'banned', 'skip', 'avoid', 'without', 'wo', 'allow',
  'allowed', 'allowing', 'forbid', 'forbidden', 'need', 'needs', 'needed', 'want', 'wants', 'looking',
  'help', 'please', 'pls', 'plz', 'someone', 'anyone', 'tell', 'show', 'explain', 'know', 'trying',
  'try', 'into', 'from', 'onto', 'with', 'slot', 'slots', 'machine', 'tm', 'tms', 'tutor', 'pass',
  'passes', 'passing', 'transfer', 'transfers', 'teach', 'teaches', 'learn', 'learns', 'learning',
  'obtain', 'find', 'finding', 'still', 'even', 'also', 'too', 'though', 'instead', 'rather', 'than',
  'possible', 'impossible', 'whether', 'there', 'here', 'about', 'around', 'already', 'give', 'take',
  'work', 'works', 'working', 'okay', 'ok', 'fine', 'sure', 'hey', 'yo', 'btw', 'idk', 'tbh', 'just',
  'really', 'actually', 'maybe', 'somehow', 'perhaps', 'sorry', 'thanks', 'thx', 'game', 'build', 'set',
  'team', 'battle', 'raid', 'tera', 'shiny', 'competitive', 'smogon', 'damage', 'calc', 'type', 'types',
]);

const TYPO_TARGET_WORDS: readonly string[] = [
  'pokemon', 'breed', 'breeding', 'breeds', 'learn', 'learns', 'learning', 'teach', 'teaches',
  'pass', 'passing', 'with', 'without', 'trade', 'trades', 'trading', 'ditto', 'ability',
  'abilities', 'hidden', 'nature', 'natures', 'evolve', 'evolves', 'evolution', 'egg', 'eggs',
  'group', 'groups', 'bridge', 'bridges', 'hatch', 'hatching', 'booster', 'speed', 'attack',
  'defense', 'special', 'mirror', 'herb', 'item', 'items', 'stone', 'stones', 'exclude',
  'excluding', 'fastest', 'route', 'chain', 'which', 'where', 'what', 'want', 'need', 'help',
  'please', 'someone', 'anyone', 'make', 'into', 'from', 'possible', 'compatible', 'partner',
  'picnic', 'transfer', 'boost', 'lower', 'raise', 'moves', 'move', 'scarlet', 'violet', 'give',
  'show', 'there', 'their', 'about', 'would', 'could', 'should', 'know', 'think', 'quickly',
  'instead', 'already', 'really', 'trying', 'using', 'allow', 'forbid', 'cannot', 'level',
  'belongs', 'between', 'parent', 'female', 'region', 'regional', 'everstone',
];

export const TYPO_BANLIST = new Set<string>([
  'with', 'without', 'no', 'not', 'allow', 'forbid', 'exclude', 'excluded', 'excluding', 'only', 'from', 'to', 'into',
]);

const STATIC_SPAM_TYPO_RE =
  /\b(?:brede|lerns|withot|pokmeon|eovlve|abillity|nautre|whcih)\b/i;

const RAW_DSL_SNAKE_IN_QUERY_RE =
  /\b(?:sp_def|sp_atk|nature_up|nature_down|hatch_booster|mirror_herb|evo_items)\b/i;

const TYPO_COMMON_EXTRA_CLEAN = new Set<string>([
  'would', 'could', 'should', 'quickly', 'instead', 'already', 'trying', 'using', 'cannot',
  'belongs', 'between', 'earlier', 'mechanics', 'damage', 'formula', 'python', 'script',
  'sort', 'story', 'stories', 'behind', 'region', 'geography', 'inspired', 'habitat', 'incense',
  'sword', 'shield', 'stadium', 'battle', 'booster', 'card', 'cards', 'boxes', 'competitive',
  'smogon', 'spread', 'spreads', 'nature', 'stats', 'pokemon', 'scarlet', 'violet',
  'possible', 'compatible', 'learning', 'teaching', 'passing', 'transferring', 'evolving',
  'evolution', 'evolutions', 'abilities', 'fastest', 'shortest', 'direct', 'without',
  'breeding', 'hatches', 'hatching', 'cycles', 'regional', 'everstone', 'someone', 'anyone',
  'please', 'explain', 'question', 'wonder', 'wondering', 'about', 'around', 'there', 'their',
  'where', 'which', 'through', 'during', 'another', 'different', 'specific', 'currently',
  'wanted', 'needed', 'looking', 'getting', 'making', 'taking', 'having', 'going',
  'knows', 'price', 'value', 'worth', 'order', 'catch', 'caught', 'movie', 'anime',
  'shiny', 'build', 'builds', 'debug', 'items', 'power', 'reset', 'series', 'rules',
  'episode', 'sparkle', 'sparkles', 'sandwich', 'outbreak', 'outbreaks', 'leader', 'leaders',
]);

const TYPO_LONG_TARGET_WORDS: readonly string[] = Array.from(
  new Set<string>([
    ...CLEAN_WORDS,
    ...TYPO_TARGET_WORDS,
    ...TYPO_COMMON_EXTRA_CLEAN,
  ])
).filter((w) => w.length >= 5 && !TYPO_BANLIST.has(w));

let cachedCleanEntityTokens: Set<string> | null = null;
export function getCleanEntityTokens(): Set<string> {
  if (cachedCleanEntityTokens) return cachedCleanEntityTokens;
  const set = new Set<string>();
  const addTokens = (s: string) => {
    for (const t of normalizeText(s).split(/[^a-z0-9]+/)) {
      if (t.length >= 2) set.add(t);
    }
  };
  for (const p of CATALOG_POKEMON) addTokens(p.name);
  for (const m of CATALOG_MOVES) addTokens(m.name);
  for (const a of CATALOG_ABILITIES) addTokens(a.name);
  for (const g of CATALOG_EGG_GROUPS) addTokens(g.name);
  for (const n of CATALOG_NATURES) addTokens(n.name);
  cachedCleanEntityTokens = set;
  return set;
}

/**
 * Checks whether `userQuery` contains any corrupted mutation of a hard-banlist polarity/preposition word
 * (`with`, `without`, `no`, `not`, `allow`, `forbid`, `exclude`, `only`, `from`, `to`, `into`).
 */
export function hasForbiddenTypoMutation(userQuery: string): boolean {
  const entityTokens = getCleanEntityTokens();
  const rawTokens = normalizeText(userQuery).split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
  for (const tok of rawTokens) {
    if (CLEAN_WORDS.has(tok) || TYPO_COMMON_EXTRA_CLEAN.has(tok) || entityTokens.has(tok)) continue;
    for (const banned of TYPO_BANLIST) {
      if (tok === banned) continue;
      const maxDist = banned.length <= 4 ? 1 : 2;
      if (Math.abs(tok.length - banned.length) > maxDist) continue;
      const dist = levenshteinDistance(tok, banned);
      if (dist >= 1 && dist <= maxDist) {
        return true;
      }
    }
  }
  return false;
}

function countPlausibleNaturalTypos(userQuery: string): number {
  const entityTokens = getCleanEntityTokens();
  const rawTokens = normalizeText(userQuery).split(/[^a-z0-9]+/).filter((t) => t.length >= 5);
  let typoCount = 0;
  for (const tok of rawTokens) {
    if (CLEAN_WORDS.has(tok) || TYPO_COMMON_EXTRA_CLEAN.has(tok) || entityTokens.has(tok)) continue;
    for (const target of TYPO_LONG_TARGET_WORDS) {
      if (Math.abs(tok.length - target.length) > 2) continue;
      const dist = levenshteinDistance(tok, target);
      if (dist >= 1 && dist <= 2) {
        typoCount++;
        break;
      }
    }
  }
  return typoCount;
}

export function hasPlausibleMildTypo(userQuery: string): boolean {
  if (STATIC_SPAM_TYPO_RE.test(userQuery)) return false;
  if (hasForbiddenTypoMutation(userQuery)) return false;
  const count = countPlausibleNaturalTypos(userQuery);
  return count >= 1 && count <= 3;
}

const cachedEvoFamilies = new Map<string, Set<string>>();

/**
 * Registers evolution edges so `validateTaskAStage1` can verify whether two species belong
 * to the same evolutionary family (`to:`-only / `from:`-only ambiguity checks).
 */
export function registerEvolutionEdges(edges: ReadonlyArray<{ fromSlug: string; toSlug: string }>): void {
  const adj = new Map<string, Set<string>>();
  for (const { fromSlug, toSlug } of edges) {
    const a = adj.get(fromSlug) ?? new Set<string>();
    a.add(toSlug);
    adj.set(fromSlug, a);
    const b = adj.get(toSlug) ?? new Set<string>();
    b.add(fromSlug);
    adj.set(toSlug, b);
  }
  const visited = new Set<string>();
  for (const start of adj.keys()) {
    if (visited.has(start)) continue;
    const comp = new Set<string>();
    const queue = [start];
    visited.add(start);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      comp.add(cur);
      for (const nxt of adj.get(cur) ?? []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
    for (const member of comp) {
      cachedEvoFamilies.set(member, comp);
    }
  }
}

function validateDslShapeLines(dslText: string): string[] {
  const errors: string[] = [];
  const lines = dslText.split('\n');
  if (lines.length === 0 || !lines[0]?.startsWith('intent: ')) {
    errors.push('DSL must start with "intent: ".');
    return errors;
  }

  const seenKeys = new Set<string>();
  for (const line of lines) {
    if (!line.trim()) {
      errors.push('DSL must not contain blank lines.');
      continue;
    }
    const colonIdx = line.indexOf(': ');
    if (colonIdx <= 0) {
      errors.push(`Malformed DSL line (expected "key: value"): "${line}"`);
      continue;
    }
    const key = line.slice(0, colonIdx);
    const value = line.slice(colonIdx + 2);
    if (seenKeys.has(key)) {
      errors.push(`Duplicate DSL key "${key}".`);
    }
    seenKeys.add(key);

    if (key === 'max_hops' || key === 'maxHops') {
      errors.push('max_hops is prohibited in DSL v1.');
    }

    if (
      key === 'target' ||
      key === 'partner' ||
      key === 'move' ||
      key === 'ability' ||
      key === 'from' ||
      key === 'to'
    ) {
      if (!ENTITY_RE.test(value)) {
        errors.push(`Value "${value}" for "${key}" violates GBNF entity bounds.`);
      }
    } else if (key === 'exclude') {
      const items = value.split(', ');
      if (items.length === 0 || items.length > 5) {
        errors.push(`"exclude" must list 1..5 entities, got ${items.length}.`);
      }
      for (const item of items) {
        if (!ENTITY_RE.test(item)) {
          errors.push(`Excluded entity "${item}" violates GBNF entity bounds.`);
        }
      }
    }
  }

  return errors;
}

export interface ValidateTaskAStage1Options {
  sessionSettings?: SessionSettings;
  styleRegister?: StyleRegister;
  intent?: QueryIntent;
  category?: SynthCategory;
}

/**
 * Stage 1 (Deterministic TS, $0) verification for Task A (`dsl`).
 */
export function validateTaskAStage1(
  goldDsl: string,
  userQuery: string,
  options: ValidateTaskAStage1Options = {}
): Stage1Result {
  const errors: string[] = [];

  const q = userQuery.trim();
  if (q.length < 5 || q.length > 500) {
    errors.push(`user_query length (${q.length}) outside [5, 500] bounds.`);
  }
  if (THINK_TAG_RE.test(q) || THINK_TAG_RE.test(goldDsl)) {
    errors.push(THINK_TAG_MSG_A);
  }
  const protectedHitsA = findProtectedAssetViolations(q);
  for (const hit of protectedHitsA) {
    errors.push(`user_query references protected asset/flavor-text content (${hit}).`);
  }
  if (/^intent:\s/m.test(q)) {
    errors.push('user_query must be natural language, not raw DSL.');
  }
  if (RAW_DSL_SNAKE_IN_QUERY_RE.test(q)) {
    errors.push('user_query contains raw snake_case DSL token (e.g. sp_def/sp_atk/hatch_booster).');
  }

  errors.push(...validateDslShapeLines(goldDsl));

  let parsedIr: BreederQueryIR | null = null;
  let parsedIntent: QueryIntent | undefined = options.intent;
  const settings = options.sessionSettings ?? DEFAULT_SETTINGS;
  try {
    const ir = parseDsl(goldDsl, settings);
    parsedIr = ir;
    parsedIntent = ir.intent;
    // Enforce exact canonical override-only DSL emission (no redundant defaults or out-of-order lines)
    const canonicalOverrideDsl = formatDsl(ir, settings)
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '');
    if (goldDsl !== canonicalOverrideDsl) {
      errors.push(
        `Non-canonical or non-override DSL emission: expected "${canonicalOverrideDsl.replace(/\n/g, '; ')}".`
      );
    }
  } catch (err) {
    errors.push(`parseDsl failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (parsedIr) {
    const excluded = new Set(parsedIr.constraints.excludedFamilies);
    if (parsedIr.intent === 'evolution_path') {
      const fromSlug = parsedIr.entities.fromPokemon;
      const toSlug = parsedIr.entities.toPokemon;
      if ((fromSlug && excluded.has(fromSlug)) || (toSlug && excluded.has(toSlug))) {
        errors.push('Self-contradictory evolution_path DSL excludes its own from: or to: species.');
      }

      // Check directional clarity and uncaptured family mentions on to:-only / from:-only evolution_path
      const mentionedPokemon = Array.from(
        findCatalogEntitiesInProse(q, { caseInsensitiveAll: true })
      )
        .filter((tag) => tag.startsWith('pokemon:'))
        .map((tag) => tag.slice('pokemon:'.length));

      if (toSlug && !fromSlug) {
        const fam = cachedEvoFamilies.get(toSlug);
        for (const mSlug of mentionedPokemon) {
          if (mSlug === toSlug || excluded.has(mSlug)) continue;
          // If family graph loaded, reject same-family members; if not loaded, reject any other non-excluded Pokemon
          if (!fam || fam.has(mSlug)) {
            errors.push(
              `to:-only evolution_path query mentions "${mSlug}" without a matching from: slot.`
            );
          }
        }
        if (/evolution\s+path\b/i.test(q) && !/\b(?:into|to|get|obtain|from)\b/i.test(q)) {
          errors.push('to:-only evolution_path query uses ambiguous bare "evolution path" without directional cue.');
        }
      } else if (fromSlug && !toSlug) {
        const fam = cachedEvoFamilies.get(fromSlug);
        for (const mSlug of mentionedPokemon) {
          if (mSlug === fromSlug || excluded.has(mSlug)) continue;
          if (!fam || fam.has(mSlug)) {
            errors.push(
              `from:-only evolution_path query mentions "${mSlug}" without a matching to: slot.`
            );
          }
        }
        if (/evolution\s+path\b/i.test(q) && !/\b(?:into|from|evolves|evolve|evolutions|become|turn)\b/i.test(q)) {
          errors.push('from:-only evolution_path query uses ambiguous bare "evolution path" without directional cue.');
        }
      }
    } else if (parsedIr.intent === 'breeding_plan') {
      if (
        (parsedIr.entities.targetPokemon && excluded.has(parsedIr.entities.targetPokemon)) ||
        (parsedIr.entities.partnerPokemon && excluded.has(parsedIr.entities.partnerPokemon))
      ) {
        errors.push('Self-contradictory breeding_plan DSL excludes its own target: or partner: species.');
      }
    }

    if (options.category === 'multi_constraint') {
      const hasModifierOrConstraint =
        Boolean(parsedIr.entities.ability) ||
        Boolean(parsedIr.entities.nature) ||
        Boolean(parsedIr.entities.natureUp) ||
        Boolean(parsedIr.entities.natureDown) ||
        parsedIr.constraints.excludedFamilies.length > 0 ||
        parsedIr.overrides.allowMirrorHerb !== undefined ||
        parsedIr.overrides.allowDitto !== undefined ||
        parsedIr.overrides.forbidTrade !== undefined ||
        parsedIr.overrides.forbidEvoItems !== undefined;
      if (!hasModifierOrConstraint) {
        errors.push('multi_constraint row has 0 explicit constraints or modifiers.');
      }
    }
  }

  // Ban misleading Ditto/egg-group breeding paraphrases on egg_bridge (must ask about dual-group bridges)
  if (parsedIntent === 'egg_bridge') {
    if (
      /\b(?:can\s+i|can\s+you|could\s+i|how\s+(?:do\s+i|to))\s+breed\s+(?:a\s+)?ditto\s+with\b/i.test(q) ||
      /\bbreed\s+(?:a\s+|an\s+)?ditto\s+with\s+(?:a\s+|an\s+)?[a-z0-9 -]+\s+egg\s+group\b/i.test(q) ||
      /\bcan\s+(?:a|an)\s+[a-z0-9 -]+\s+egg\s+group\b[^?]{0,40}\bbreed\s+with\b/i.test(q)
    ) {
      errors.push('egg_bridge query must ask about a dual-Egg-Group bridge species, not breeding Ditto or two groups directly.');
    }
  }

  if (options.styleRegister === 'terse_terminal') {
    const wordCount = q.split(/\s+/).filter(Boolean).length;
    if (wordCount > 18) {
      errors.push(`terse_terminal query exceeds 18 words (${wordCount}).`);
    }
    if (/^(?:how do i|how to|is there a way|can i|could you|what is the)\b/i.test(q)) {
      errors.push('terse_terminal query must use imperative/fragment style without "How do I / Is there a way / Can I".');
    }
  } else if (options.styleRegister === 'gamer_slang') {
    const hasSlangToken =
      /\b(?:ha|picnic|no trades?|no trade evo|w\/o|without ditto|evo|evos|lvl|lv|em|egg move|egg moves|mon|mons|pass|transfer|atk|def|spatk|spdef|spe|sp\.?\s?atk|sp\.?\s?def|gonna|wanna|pls|plz|can u|u pass|ddance|sd|yo|hey|btw|idk|tbh|lowkey)\b/i.test(q);
    if (/^(?:how do i breed a|what is the fastest way to breed)\b/i.test(q) && !hasSlangToken) {
      errors.push('gamer_slang query uses formal boilerplate without casual slang/shorthand.');
    }
    if (parsedIntent !== 'abstain' && !hasSlangToken && !/^[a-z]/.test(q)) {
      errors.push('gamer_slang query lacks casual player phrasing or lowercase shorthand.');
    }
  } else if (options.styleRegister === 'mild_typo') {
    if (STATIC_SPAM_TYPO_RE.test(q)) {
      errors.push('mild_typo query uses banned static spam typo token.');
    } else if (hasForbiddenTypoMutation(q)) {
      errors.push('mild_typo query mutated a banned negation/preposition/polarity word.');
    } else if (!hasPlausibleMildTypo(q)) {
      errors.push('mild_typo query lacks 1-3 natural typos on words >= 5 characters.');
    }
  }

  return { ok: errors.length === 0, errors };
}

interface EntityLookup {
  pokemonNames: Map<string, string>;
  multiWordEntities: Map<string, string>;
  capitalizedSingleEntities: Map<string, string>;
}

let cachedLookup: EntityLookup | null = null;

function getEntityLookup(): EntityLookup {
  if (cachedLookup) return cachedLookup;

  const pokemonNames = new Map<string, string>();
  const multiWordEntities = new Map<string, string>();
  const capitalizedSingleEntities = new Map<string, string>();

  for (const p of CATALOG_POKEMON) {
    const norm = normalizeText(p.name);
    pokemonNames.set(norm, p.slug);
    for (const alias of p.aliases) {
      if (!alias.includes('-')) {
        pokemonNames.set(normalizeText(alias), p.slug);
      }
    }
    if (norm.includes(' ')) {
      multiWordEntities.set(norm, `pokemon:${p.slug}`);
    } else {
      capitalizedSingleEntities.set(p.name, `pokemon:${p.slug}`);
    }
  }

  for (const m of CATALOG_MOVES) {
    const norm = normalizeText(m.name);
    if (norm.includes(' ')) {
      multiWordEntities.set(norm, `move:${m.slug}`);
    } else {
      capitalizedSingleEntities.set(m.name, `move:${m.slug}`);
    }
  }

  for (const a of CATALOG_ABILITIES) {
    const norm = normalizeText(a.name);
    if (norm.includes(' ')) {
      multiWordEntities.set(norm, `ability:${a.slug}`);
    } else {
      capitalizedSingleEntities.set(a.name, `ability:${a.slug}`);
    }
  }

  for (const eg of CATALOG_EGG_GROUPS) {
    const norm = normalizeText(eg.name);
    if (norm.includes(' ')) {
      multiWordEntities.set(norm, `egg_group:${eg.slug}`);
    } else {
      capitalizedSingleEntities.set(eg.name, `egg_group:${eg.slug}`);
    }
  }

  for (const n of CATALOG_NATURES) {
    capitalizedSingleEntities.set(n.name, `nature:${n.slug}`);
  }

  cachedLookup = { pokemonNames, multiWordEntities, capitalizedSingleEntities };
  return cachedLookup;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Extracts catalog entities referenced in text.
 * When `caseInsensitiveAll` is true (used for the allowlist built from userQuery + payload),
 * single-word Moves/Abilities/Natures/EggGroups are matched regardless of capitalization.
 */
export function findCatalogEntitiesInProse(
  text: string,
  options: { caseInsensitiveAll?: boolean } = {}
): Set<string> {
  const lookup = getEntityLookup();
  const found = new Set<string>();
  const normText = normalizeText(text);
  let residualForSingleCap = text;

  // 1. Multi-word entities (case-insensitive normalized boundary match)
  for (const [normName, tag] of lookup.multiWordEntities.entries()) {
    const re = new RegExp(`(^|[^a-z0-9])${escapeRegex(normName)}([^a-z0-9]|$)`, 'i');
    if (re.test(normText)) {
      found.add(tag);
      // Mask matched multi-word phrases so "Dragon" inside "Dragon Dance" isn't misread as Egg Group "Dragon"
      residualForSingleCap = residualForSingleCap.replace(
        new RegExp(escapeRegex(normName), 'gi'),
        ' '
      );
    }
  }

  // 2. Single-word Pokemon names (case-insensitive boundary match)
  for (const [normName, slug] of lookup.pokemonNames.entries()) {
    if (!normName.includes(' ')) {
      const re = new RegExp(`(^|[^a-z0-9])${escapeRegex(normName)}([^a-z0-9]|$)`, 'i');
      if (re.test(normText)) {
        found.add(`pokemon:${slug}`);
      }
    }
  }

  // 3. Single-word Moves, Abilities, Egg Groups, Natures
  if (options.caseInsensitiveAll) {
    const normResidual = normalizeText(residualForSingleCap);
    for (const [capName, tag] of lookup.capitalizedSingleEntities.entries()) {
      const lowerName = normalizeText(capName);
      const re = new RegExp(`(^|[^a-z0-9])${escapeRegex(lowerName)}([^a-z0-9]|$)`, 'i');
      if (re.test(normResidual)) {
        found.add(tag);
      }
    }
  } else {
    const capTokens = residualForSingleCap.match(/\b[A-Z][A-Za-z0-9'.-]{1,}\b/g) ?? [];
    for (const tok of capTokens) {
      const tag = lookup.capitalizedSingleEntities.get(tok);
      if (tag) {
        found.add(tag);
      }
    }
  }

  return found;
}

/**
 * Stage 1 (Deterministic TS, $0) verification for Task B (`prose`).
 */
export function validateTaskBStage1(
  prose: string,
  payload: BrainTop1Payload,
  serializedPayload: string,
  userQuery: string
): Stage1Result {
  const errors: string[] = [];
  const trimmed = prose.trim();
  if (!trimmed) {
    errors.push('Task B prose is empty.');
    return { ok: false, errors };
  }
  if (THINK_TAG_RE.test(trimmed)) {
    errors.push(THINK_TAG_MSG_B);
  }
  const protectedHitsB = findProtectedAssetViolations(trimmed);
  for (const hit of protectedHitsB) {
    errors.push(`Task B prose references protected asset/flavor-text content (${hit}).`);
  }
  if (trimmed.includes('<SOLVER_RESULT') || trimmed.includes('</SOLVER_RESULT>')) {
    errors.push('Task B prose must not echo <SOLVER_RESULT> tags.');
  }

  const isMultiHopPayload = /BEST_OPTION \[(?:2|3)-hop/i.test(serializedPayload);
  const words = trimmed.split(/\s+/).filter(Boolean);
  const maxWords = isMultiHopPayload ? 165 : 140;
  if (words.length < 10 || words.length > maxWords) {
    errors.push(`Task B prose word count (${words.length}) outside soft bounds [10, ${maxWords}].`);
  }

  if (/\b(?:HATCH_BOOSTER|BEST_OPTION|EMPTY_REASON|ACTIVE_CONSTRAINTS|TOTAL_SOLUTIONS)\b/.test(trimmed)) {
    errors.push('Task B prose leaked raw uppercase <SOLVER_RESULT> header token.');
  }

  const lowerQueryForRegional = userQuery.toLowerCase();
  for (const badRegional of ['hisuarian', 'alolian', 'galaran', 'paldaen']) {
    if (new RegExp(`\\b${badRegional}\\b`, 'i').test(trimmed) && !lowerQueryForRegional.includes(badRegional)) {
      errors.push(`Task B prose misspelled regional form adjective ("${badRegional}").`);
    }
  }

  // Grounding check: every catalog entity mentioned in prose must exist in serializedPayload or userQuery
  const allowedEntities = new Set<string>([
    ...findCatalogEntitiesInProse(serializedPayload, { caseInsensitiveAll: true }),
    ...findCatalogEntitiesInProse(userQuery, { caseInsensitiveAll: true }),
  ]);
  const proseEntities = findCatalogEntitiesInProse(trimmed);

  for (const ent of proseEntities) {
    if (!allowedEntities.has(ent)) {
      errors.push(`Hallucinated entity "${ent}" in Task B prose not present in solver payload or user query.`);
    }
  }

  if (RAW_SLUGS_RE.test(serializedPayload) || RAW_SLUGS_RE.test(trimmed)) {
    errors.push('Raw PokéAPI slug detected in <SOLVER_RESULT> or Task B prose.');
  }
  if (/(?<![a-z_-])(?:ditto|flying)(?![a-z_-])/.test(serializedPayload)) {
    errors.push('Lowercase Egg Group slug ("ditto" or "flying") leaked in <SOLVER_RESULT>.');
  }

  if (payload.total_solutions <= 1) {
    if (
      /\beyes(?:\s+panel)?\b/i.test(trimmed) ||
      /\b(?:open|check|view|inspect|see)\b[^.?!]{0,40}\beyes\b/i.test(trimmed)
    ) {
      errors.push('Task B prose must not cue the Eyes panel when total_solutions <= 1.');
    }
  }

  const isNatureLookup = payload.top_solution?.summaryTag === 'nature' ||
    Boolean(payload.top_solution?.headline.includes('[nature]'));
  const isHatchBooster = serializedPayload.includes('HATCH_BOOSTER:');
  if (payload.intent === 'evolution_path' || isNatureLookup || isHatchBooster) {
    if (/\b(?:donor|bridge)\b/i.test(trimmed) || /->\s*bridge\s*->/i.test(trimmed)) {
      errors.push('Task B prose hallucinated donor/bridge chain wording on non-chain query.');
    }
  }

  // Enforce bridge Female step preservation on 2-hop and 3-hop chains (reject Male -> Male compression)
  const bridgeStepRe = /STEP \d+ \(Bridge\): Male [^+]+ \+ Female ([A-Za-z0-9'. -]+?) \[Egg Group:/g;
  const expectedBridges: string[] = [];
  for (const m of serializedPayload.matchAll(bridgeStepRe)) {
    if (m[1]) expectedBridges.push(m[1].trim());
  }
  if (expectedBridges.length > 0) {
    if (/\bmale\s+[A-Za-z0-9'.-]+(?:\s+[A-Za-z0-9'.-]+)?\s*(?:->|→)\s*male\b/i.test(trimmed)) {
      errors.push('Multi-hop Task B prose compressed bridge into biologically invalid Male -> Male chain.');
    }
    for (const bridgeName of expectedBridges) {
      const escBridge = escapeRegex(bridgeName);
      const maleBridgeRe = new RegExp(`\\bmale\\s+${escBridge}\\b`, 'i');
      const femaleBridgeRe = new RegExp(`\\bfemale\\s+${escBridge}\\b`, 'i');
      if (maleBridgeRe.test(trimmed) && !femaleBridgeRe.test(trimmed)) {
        errors.push(`Multi-hop Task B prose mentioned Male ${bridgeName} without Female ${bridgeName} bridge step.`);
      }
    }
  }

  const normSource = `${userQuery}\n${serializedPayload}`.toLowerCase();
  const promptEchoConcepts: Array<{ label: string; re: RegExp }> = [
    { label: 'Hidden Ability', re: /\bhidden ability\b/i },
    { label: 'Everstone', re: /\beverstone\b/i },
    { label: 'Mints', re: /\bmints?\b/i },
    { label: 'Light Ball', re: /\blight ball\b/i },
    { label: 'regional', re: /\bregional\b/i },
  ];
  for (const concept of promptEchoConcepts) {
    if (concept.re.test(trimmed) && !concept.re.test(normSource)) {
      errors.push(`System-prompt echo "${concept.label}" in prose absent from user query and solver payload.`);
    }
  }

  if (payload.status === 'empty') {
    for (const ent of proseEntities) {
      if (ent.startsWith('pokemon:') && !allowedEntities.has(ent)) {
        errors.push(`Empty-result hallucinated donor/species "${ent}".`);
      }
    }
    const normProse = normalizeText(trimmed);
    const normAllowedItemSource = normalizeText(`${userQuery}\n${serializedPayload}`);
    for (const itemName of KNOWN_EVO_ITEMS) {
      const itemRe = new RegExp(`(^|[^a-z0-9])${escapeRegex(itemName)}([^a-z0-9]|$)`, 'i');
      if (itemRe.test(normProse) && !itemRe.test(normAllowedItemSource)) {
        errors.push(`Empty-result ungrounded item "${itemName}" not present in user query or solver payload.`);
      }
    }
    if (/\b(?:open|check)\s+(?:the\s+)?eyes\b.*\bremaining\b/i.test(trimmed)) {
      errors.push('Task B prose on status=empty must not claim remaining valid routes in Eyes.');
    }
  }

  return { ok: errors.length === 0, errors };
}
