import {
  CATALOG_ABILITIES,
  CATALOG_EGG_GROUPS,
  CATALOG_MOVES,
  CATALOG_NATURES,
  CATALOG_POKEMON,
} from '../generated/catalog.js';
import type { CatalogItem, CatalogKind } from '../contracts/terminal-schema.js';
import type { NatureStat } from '../contracts/query-ir.js';

export type DslErrorCode =
  | 'DSL_SYNTAX_ERROR'
  | 'DSL_INVALID_SHAPE'
  | 'ENTITY_UNRESOLVED';

export class DslParseError extends Error {
  readonly code: DslErrorCode;
  readonly field?: string;

  constructor(code: DslErrorCode, message: string, field?: string) {
    super(message);
    this.name = 'DslParseError';
    this.code = code;
    if (field !== undefined) {
      this.field = field;
    }
  }
}

export function normalizeText(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/['’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeLoose(raw: string): string {
  return normalizeText(raw).replace(/[^a-z0-9]/g, '');
}

export function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ai = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ai === b.charCodeAt(j - 1) ? 0 : 1;
      const del = (prev[j] ?? 0) + 1;
      const ins = (curr[j - 1] ?? 0) + 1;
      const sub = (prev[j - 1] ?? 0) + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    for (let j = 0; j <= n; j++) {
      prev[j] = curr[j] ?? 0;
    }
  }
  return prev[n] ?? 0;
}

interface IndexedEntry {
  slug: string;
  name: string;
  exactKeys: string[];
  aliasKeys: string[];
  looseKeys: string[];
}

function buildPokemonIndex(): IndexedEntry[] {
  return CATALOG_POKEMON.map((p) => {
    const exactKeys = [normalizeText(p.name), normalizeText(p.slug)];
    const aliasKeys = p.aliases.map(normalizeText);
    const looseKeys = Array.from(
      new Set([normalizeLoose(p.name), normalizeLoose(p.slug), ...p.aliases.map(normalizeLoose)])
    );
    return { slug: p.slug, name: p.name, exactKeys, aliasKeys, looseKeys };
  });
}

function buildMoveIndex(): IndexedEntry[] {
  return CATALOG_MOVES.map((m) => ({
    slug: m.slug,
    name: m.name,
    exactKeys: [normalizeText(m.name), normalizeText(m.slug)],
    aliasKeys: [],
    looseKeys: Array.from(new Set([normalizeLoose(m.name), normalizeLoose(m.slug)])),
  }));
}

function buildAbilityIndex(): IndexedEntry[] {
  return CATALOG_ABILITIES.map((a) => ({
    slug: a.slug,
    name: a.name,
    exactKeys: [normalizeText(a.name), normalizeText(a.slug)],
    aliasKeys: [],
    looseKeys: Array.from(new Set([normalizeLoose(a.name), normalizeLoose(a.slug)])),
  }));
}

function buildEggGroupIndex(): IndexedEntry[] {
  return CATALOG_EGG_GROUPS.map((eg) => ({
    slug: eg.slug,
    name: eg.name,
    exactKeys: [normalizeText(eg.name), normalizeText(eg.slug)],
    aliasKeys: [],
    looseKeys: Array.from(new Set([normalizeLoose(eg.name), normalizeLoose(eg.slug)])),
  }));
}

function buildNatureIndex(): IndexedEntry[] {
  return CATALOG_NATURES.map((n) => ({
    slug: n.slug,
    name: n.name,
    exactKeys: [normalizeText(n.name), normalizeText(n.slug)],
    aliasKeys: [],
    looseKeys: Array.from(new Set([normalizeLoose(n.name), normalizeLoose(n.slug)])),
  }));
}

const INDEXES: Record<CatalogKind, IndexedEntry[]> = {
  pokemon: buildPokemonIndex(),
  move: buildMoveIndex(),
  ability: buildAbilityIndex(),
  egg_group: buildEggGroupIndex(),
  nature: buildNatureIndex(),
};

/**
 * Resolves a natural English entity string deterministically in 3 steps:
 * (1) Exact canonical name / slug (case-insensitive, diacritics stripped)
 * (2) Exact alias lookup (e.g. "Alolan Vulpix" -> "vulpix-alola")
 * (3) Deterministic Levenshtein fuzzy match (distance <= 2 for tokens len >= 5; ties throw)
 */
export function resolveEntitySlug(kind: CatalogKind, rawValue: string, field?: string): string {
  const norm = normalizeText(rawValue);
  if (!norm) {
    throw new DslParseError('ENTITY_UNRESOLVED', `Empty ${kind} entity value.`, field);
  }

  const entries = INDEXES[kind];

  // Step 1: exact canonical name or slug. Duplicate display names (e.g. two
  // abilities named "As One") are ambiguous by definition: the no-guess rule
  // requires a deterministic ambiguity error, never a first-match selection.
  const exactMatches = entries.filter((entry) => entry.exactKeys.includes(norm));
  if (exactMatches.length > 1) {
    const distinctSlugs = new Set(exactMatches.map((e) => e.slug));
    if (distinctSlugs.size > 1) {
      throw new DslParseError(
        'ENTITY_UNRESOLVED',
        `Ambiguous ${kind} "${rawValue}" matched multiple candidates: ${exactMatches.map((m) => m.slug).join(', ')}. Disambiguate with the qualified name (e.g. ${getCanonicalEntityName(kind, exactMatches[0]!.slug)}).`,
        field
      );
    }
  }
  if (exactMatches.length === 1) {
    return exactMatches[0]!.slug;
  }

  // Step 2: exact alias lookup (plus hyphen/space loose match); same ambiguity rule.
  const aliasMatches = entries.filter((entry) => entry.aliasKeys.includes(norm));
  if (aliasMatches.length > 1) {
    const distinctSlugs = new Set(aliasMatches.map((e) => e.slug));
    if (distinctSlugs.size > 1) {
      throw new DslParseError(
        'ENTITY_UNRESOLVED',
        `Ambiguous ${kind} "${rawValue}" matched multiple candidates: ${aliasMatches.map((m) => m.slug).join(', ')}.`,
        field
      );
    }
  }
  if (aliasMatches.length === 1) {
    return aliasMatches[0]!.slug;
  }

  const loose = normalizeLoose(rawValue);
  const looseExactMatches = entries.filter((e) => e.looseKeys.includes(loose));
  if (looseExactMatches.length === 1 && looseExactMatches[0]) {
    return looseExactMatches[0].slug;
  }

  // Step 3: deterministic fuzzy matching (only for closed-domain names >= 5 chars, edit distance <= 2)
  // Egg groups and natures are GBNF-enum locked, so only fuzzy-match open catalogs (or >= 5 chars)
  if (loose.length >= 5) {
    let bestDist = Infinity;
    let bestMatches: IndexedEntry[] = [];

    for (const entry of entries) {
      let minEntryDist = Infinity;
      for (const candidate of entry.looseKeys) {
        if (Math.abs(candidate.length - loose.length) > 2) continue;
        const d = levenshteinDistance(loose, candidate);
        if (d < minEntryDist) {
          minEntryDist = d;
        }
      }
      if (minEntryDist <= 2) {
        if (minEntryDist < bestDist) {
          bestDist = minEntryDist;
          bestMatches = [entry];
        } else if (minEntryDist === bestDist) {
          bestMatches.push(entry);
        }
      }
    }

    if (bestMatches.length === 1 && bestMatches[0]) {
      return bestMatches[0].slug;
    }
    if (bestMatches.length > 1) {
      throw new DslParseError(
        'ENTITY_UNRESOLVED',
        `Ambiguous ${kind} "${rawValue}" matched multiple candidates: ${bestMatches.map((m) => m.name).join(', ')}.`,
        field
      );
    }
  }

  throw new DslParseError(
    'ENTITY_UNRESOLVED',
    `Unknown ${kind} "${rawValue}" in Strict Gen 9 catalog.`,
    field
  );
}

/**
 * Returns the canonical display name for a slug. When a display name is
 * duplicated across slugs (B02-M05, e.g. both "As One" abilities), a
 * deterministic slug-derived discriminator is appended so `formatDsl` emits a
 * string that resolves back to the exact same slug instead of always the first
 * duplicate.
 */
export function getCanonicalEntityName(kind: CatalogKind, slug: string): string {
  const found = INDEXES[kind].find((e) => e.slug === slug);
  if (!found) return slug;
  const duplicates = INDEXES[kind].filter((e) => e.name === found.name);
  if (duplicates.length <= 1) return found.name;

  const slugPrefix = found.name.toLowerCase().replace(/\s+/g, '-');
  if (!found.slug.startsWith(`${slugPrefix}-`)) return found.name;
  const suffix = found.slug.slice(slugPrefix.length + 1);
  const discriminator = suffix
    .split('-')
    .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : ''))
    .join(' ')
    .trim();
  return discriminator ? `${found.name} (${discriminator})` : found.name;
}

export function dslStatToDbStat(stat: NatureStat): string {
  if (stat === 'sp_atk') return 'special-attack';
  if (stat === 'sp_def') return 'special-defense';
  return stat;
}

export function dbStatToDslStat(stat: string | null): NatureStat | null {
  if (!stat) return null;
  if (stat === 'special-attack') return 'sp_atk';
  if (stat === 'special-defense') return 'sp_def';
  if (stat === 'attack' || stat === 'defense' || stat === 'speed') return stat;
  return null;
}

export function formatNatureStatLabel(stat: string | null): string {
  switch (stat) {
    case 'attack':
      return 'Attack';
    case 'defense':
      return 'Defense';
    case 'special-attack':
    case 'sp_atk':
      return 'Sp. Atk';
    case 'special-defense':
    case 'sp_def':
      return 'Sp. Def';
    case 'speed':
      return 'Speed';
    default:
      return stat ?? '';
  }
}

export function searchCatalogItems(
  kind: CatalogKind,
  query: string,
  limit = 8
): CatalogItem[] {
  const q = normalizeText(query);
  const scored: Array<{ score: number; item: CatalogItem }> = [];

  if (kind === 'pokemon') {
    for (const p of CATALOG_POKEMON) {
      const nName = normalizeText(p.name);
      const nSlug = normalizeText(p.slug);
      const aliasHit = p.aliases.some((a) => normalizeText(a).includes(q));
      let score = 999;
      if (!q) score = 10;
      else if (nName === q || nSlug === q) score = 0;
      else if (nName.startsWith(q) || nSlug.startsWith(q)) score = 1;
      else if (p.aliases.some((a) => normalizeText(a).startsWith(q))) score = 2;
      else if (nName.includes(q) || nSlug.includes(q)) score = 3;
      else if (aliasHit) score = 4;
      if (score < 999) {
        const tags: string[] = [];
        if (!p.canBreed) tags.push('No-Eggs');
        if (p.slug.includes('-alola') || p.slug.includes('-galar') || p.slug.includes('-hisui')) {
          tags.push('Regional · Everstone');
        } else if (p.slug.includes('-paldea')) {
          tags.push('Paldea');
        }
        if (p.slug.endsWith('-male')) tags.push('♂ Only');
        if (p.slug.endsWith('-female')) tags.push('♀ Only');
        scored.push({
          score,
          item: { id: p.slug, label: p.name, kind: 'pokemon', tags, aliases: p.aliases },
        });
      }
    }
  } else if (kind === 'move') {
    for (const m of CATALOG_MOVES) {
      const nName = normalizeText(m.name);
      const nSlug = normalizeText(m.slug);
      let score = 999;
      if (!q) score = 10;
      else if (nName === q || nSlug === q) score = 0;
      else if (nName.startsWith(q) || nSlug.startsWith(q)) score = 1;
      else if (nName.includes(q) || nSlug.includes(q)) score = 3;
      if (score < 999) {
        scored.push({
          score,
          item: { id: m.slug, label: m.name, kind: 'move', tags: [m.type, m.category] },
        });
      }
    }
  } else if (kind === 'ability') {
    for (const a of CATALOG_ABILITIES) {
      const nName = normalizeText(a.name);
      const nSlug = normalizeText(a.slug);
      let score = 999;
      if (!q) score = 10;
      else if (nName === q || nSlug === q) score = 0;
      else if (nName.startsWith(q) || nSlug.startsWith(q)) score = 1;
      else if (nName.includes(q) || nSlug.includes(q)) score = 3;
      if (score < 999) {
        scored.push({
          score,
          item: {
            id: a.slug,
            label: a.name,
            kind: 'ability',
            tags: a.isHatchBooster ? ['Hatch Booster'] : [],
          },
        });
      }
    }
  } else if (kind === 'egg_group') {
    for (const eg of CATALOG_EGG_GROUPS) {
      const nName = normalizeText(eg.name);
      const nSlug = normalizeText(eg.slug);
      let score = 999;
      if (!q) score = 10;
      else if (nName === q || nSlug === q) score = 0;
      else if (nName.startsWith(q) || nSlug.startsWith(q)) score = 1;
      else if (nName.includes(q) || nSlug.includes(q)) score = 3;
      if (score < 999) {
        scored.push({
          score,
          item: { id: eg.slug, label: eg.name, kind: 'egg_group', tags: [] },
        });
      }
    }
  } else {
    for (const n of CATALOG_NATURES) {
      const nName = normalizeText(n.name);
      const nSlug = normalizeText(n.slug);
      let score = 999;
      if (!q) score = 10;
      else if (nName === q || nSlug === q) score = 0;
      else if (nName.startsWith(q) || nSlug.startsWith(q)) score = 1;
      else if (nName.includes(q) || nSlug.includes(q)) score = 3;
      if (score < 999) {
        const tags = n.isNeutral
          ? ['Neutral']
          : [`+${formatNatureStatLabel(n.increasedStat)}`, `-${formatNatureStatLabel(n.decreasedStat)}`];
        scored.push({
          score,
          item: { id: n.slug, label: n.name, kind: 'nature', tags },
        });
      }
    }
  }

  // B02-L10: code-unit ordering (not host-locale localeCompare) so equal-score
  // hits are byte-identical across runtimes and machines.
  scored.sort((a, b) =>
    a.score - b.score ||
    (a.item.label < b.item.label ? -1 : a.item.label > b.item.label ? 1 : 0)
  );
  return scored.slice(0, limit).map((s) => s.item);
}
