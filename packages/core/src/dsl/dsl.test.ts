import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  type ActiveQueryDraft,
  type SessionSettings,
} from '../contracts/query-ir.js';
import { DslParseError, resolveEntitySlug } from './entity-resolver.js';
import { formatDsl } from './formatter.js';
import { getActiveOverrides, selectAbstainMessage } from './merge-settings.js';
import { parseDsl } from './parser.js';

const CANONICAL_GOLD_CASES: Array<{ name: string; dsl: string; settings?: SessionSettings }> = [
  { name: '01 · breeding_plan target + move', dsl: 'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance' },
  { name: '02 · breeding_plan target + move + trade forbid', dsl: 'intent: breeding_plan\ntarget: Charmander\nmove: Belly Drum\ntrade: forbid' },
  { name: '03 · breeding_plan mirror_herb allow', dsl: 'intent: breeding_plan\ntarget: Raichu\nmove: Fake Out\nmirror_herb: allow' },
  { name: '04 · breeding_plan ditto forbid + evo_items forbid', dsl: 'intent: breeding_plan\ntarget: Pichu\nmove: Volt Tackle\nditto: forbid\nevo_items: forbid' },
  { name: '05 · breeding_plan ability hidden', dsl: 'intent: breeding_plan\ntarget: Scorbunny\nability: hidden' },
  { name: '06 · breeding_plan ability named', dsl: 'intent: breeding_plan\ntarget: Squirtle\nability: Rain Dish' },
  { name: '07 · breeding_plan named nature', dsl: 'intent: breeding_plan\ntarget: Axew\nmove: First Impression\nnature: Adamant' },
  { name: '08 · breeding_plan nature_up + nature_down', dsl: 'intent: breeding_plan\ntarget: Eevee\nnature_up: sp_atk\nnature_down: attack' },
  { name: '09 · breeding_plan nature_up only', dsl: 'intent: breeding_plan\ntarget: Pikachu\nnature_up: speed' },
  { name: '10 · breeding_plan nature_down only', dsl: 'intent: breeding_plan\ntarget: Torkoal\nnature_down: speed' },
  { name: '11 · breeding_plan exclude list', dsl: 'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance\nexclude: Horsea, Gyarados' },
  { name: '12 · breeding_plan partner compat', dsl: 'intent: breeding_plan\ntarget: Horsea\npartner: Squirtle' },
  { name: '13 · breeding_plan partner + ditto forbid', dsl: 'intent: breeding_plan\ntarget: Tandemaus\npartner: Ditto\nditto: forbid' },
  { name: '14 · breeding_plan Alolan regional alias', dsl: 'intent: breeding_plan\ntarget: Alolan Vulpix\nmove: Moonblast' },
  { name: '15 · breeding_plan Paldean regional alias', dsl: 'intent: breeding_plan\ntarget: Paldean Wooper\nmove: Recover' },
  { name: '16 · breeding_plan female dimorphism alias', dsl: 'intent: breeding_plan\ntarget: Female Indeedee\nability: Psychic Surge' },
  { name: '17 · breeding_plan hatch_booster', dsl: 'intent: breeding_plan\nhatch_booster: true' },
  { name: '18 · breeding_plan hatch_booster + trade forbid', dsl: 'intent: breeding_plan\nhatch_booster: true\ntrade: forbid\nevo_items: forbid' },
  { name: '19 · breeding_plan pure nature lookup', dsl: 'intent: breeding_plan\nnature: Jolly' },
  { name: '20 · breeding_plan pure nature_up + nature_down', dsl: 'intent: breeding_plan\nnature_up: speed\nnature_down: sp_atk' },
  { name: '21 · evolution_path from -> to', dsl: 'intent: evolution_path\nfrom: Scyther\nto: Kleavor\ntrade: forbid' },
  { name: '22 · evolution_path from only', dsl: 'intent: evolution_path\nfrom: Eevee\nevo_items: forbid' },
  { name: '23 · evolution_path to only', dsl: 'intent: evolution_path\nto: Annihilape' },
  { name: '24 · egg_bridge Monster + Water 1', dsl: 'intent: egg_bridge\ngroup_a: Monster\ngroup_b: Water 1' },
  { name: '25 · egg_bridge Field + Dragon + exclude', dsl: 'intent: egg_bridge\ngroup_a: Field\ngroup_b: Dragon\ntrade: forbid\nexclude: Ekans' },
  { name: '26 · abstain battle_stats', dsl: 'intent: abstain\nreason: battle_stats' },
  { name: '27 · abstain unsupported_gen', dsl: 'intent: abstain\nreason: unsupported_gen' },
  { name: '28 · abstain multi_move', dsl: 'intent: abstain\nreason: multi_move' },
  { name: '29 · abstain off_topic', dsl: 'intent: abstain\nreason: off_topic' },
  {
    name: '30 · non-default SessionSettings override reversal',
    dsl: 'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance\nmirror_herb: forbid',
    settings: { ...DEFAULT_SETTINGS, allowMirrorHerb: true },
  },
];

describe('packages/core/src/dsl', () => {
  it.each(CANONICAL_GOLD_CASES)('round-trips $name', ({ dsl, settings }) => {
    const activeSettings = settings ?? DEFAULT_SETTINGS;
    const settingsSnapshot = structuredClone(activeSettings);

    const ir1 = parseDsl(dsl, activeSettings);
    const formatted = formatDsl(ir1, activeSettings);
    const ir2 = parseDsl(formatted, activeSettings);

    expect(ir2.intent).toBe(ir1.intent);
    expect(ir2.entities).toEqual(ir1.entities);
    expect(ir2.constraints).toEqual(ir1.constraints);
    expect(ir2.abstainReason).toBe(ir1.abstainReason);
    // SessionSettings immutability guarantee
    expect(activeSettings).toEqual(settingsSnapshot);
  });

  it('resolves regional, gender, diacritic, and deterministic fuzzy names', () => {
    expect(resolveEntitySlug('pokemon', 'Alolan Vulpix')).toBe('vulpix-alola');
    expect(resolveEntitySlug('pokemon', 'Paldean Wooper')).toBe('wooper-paldea');
    expect(resolveEntitySlug('pokemon', 'Female Indeedee')).toBe('indeedee-female');
    expect(resolveEntitySlug('pokemon', 'Flabebe')).toBe('flabebe');
    expect(resolveEntitySlug('pokemon', 'Squrtle')).toBe('squirtle');
    expect(resolveEntitySlug('move', 'Dragn Dance')).toBe('dragon-dance');
  });

  it('tracks activeOverrides relative to SessionSettings without mutating settings', () => {
    const settings: SessionSettings = { ...DEFAULT_SETTINGS };
    const ir = parseDsl(
      'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance\nmirror_herb: allow\ntrade: forbid',
      settings
    );
    expect(getActiveOverrides(ir, settings)).toEqual(['allowMirrorHerb', 'forbidTrade']);
    expect(settings.allowMirrorHerb).toBe(false);
    expect(settings.forbidTrade).toBe(false);
  });

  it('selects deterministic static abstain messages via FNV-1a', () => {
    const m1 = selectAbstainMessage('battle_stats', '  Best EVs for Garchomp?  ');
    const m2 = selectAbstainMessage('battle_stats', 'best evs for garchomp?');
    expect(m1).toBe(m2);
    expect(m1.length).toBeGreaterThanOrEqual(20);
  });

  describe('negative invalid-shape & syntax rejection', () => {
    const badInputs: Array<{ name: string; dsl: string; expectedCode?: string }> = [
      { name: 'empty input', dsl: '   ' },
      { name: 'missing intent first line', dsl: 'target: Squirtle\nintent: breeding_plan' },
      { name: 'duplicate key', dsl: 'intent: breeding_plan\ntarget: Squirtle\ntarget: Charmander' },
      { name: 'partner combined with move', dsl: 'intent: breeding_plan\ntarget: Horsea\npartner: Squirtle\nmove: Dragon Dance' },
      { name: 'partner combined with exclude', dsl: 'intent: breeding_plan\ntarget: Horsea\npartner: Squirtle\nexclude: Ditto' },
      { name: 'maxHops in DSL rejected', dsl: 'intent: breeding_plan\ntarget: Squirtle\nmax_hops: 2' },
      { name: 'unknown intent rejected', dsl: 'intent: team_builder\ntarget: Squirtle' },
      { name: 'nature combined with nature_up', dsl: 'intent: breeding_plan\ntarget: Squirtle\nnature: Jolly\nnature_up: speed' },
      { name: 'trailing garbage rejected', dsl: 'intent: abstain\nreason: off_topic\ngarbage line without colon' },
      { name: 'unknown entity fails fast', dsl: 'intent: breeding_plan\ntarget: MissingNo999', expectedCode: 'ENTITY_UNRESOLVED' },
      { name: 'short ambiguous fuzzy token fails fast', dsl: 'intent: breeding_plan\ntarget: Xyz', expectedCode: 'ENTITY_UNRESOLVED' },
      { name: 'abstain with extra fields rejected', dsl: 'intent: abstain\nreason: off_topic\ntarget: Squirtle' },
    ];

    it.each(badInputs)('rejects $name', ({ dsl, expectedCode }) => {
      try {
        parseDsl(dsl);
        throw new Error('Expected parseDsl to throw');
      } catch (err) {
        expect(err).toBeInstanceOf(DslParseError);
        if (expectedCode) {
          expect((err as DslParseError).code).toBe(expectedCode);
        }
      }
    });
  });
});

describe('packages/core/src/dsl · formatter subMode & overrides (B02 P2: L01 + L15)', () => {
  it('serializes a hatch-booster-hinted draft with empty entities to parseable DSL (B02-L01)', () => {
    const draft: ActiveQueryDraft = {
      schemaVersion: 'ir-v1',
      intent: 'breeding_plan',
      subMode: 'hatch_booster',
      entities: {},
      constraints: { ...DEFAULT_SETTINGS, excludedFamilies: [] },
      overrides: {},
    };

    const dslText = formatDsl(draft);
    expect(dslText).toBe('intent: breeding_plan\nhatch_booster: true');

    const reparsed = parseDsl(dslText);
    expect(reparsed.entities.hatchBooster).toBe(true);
    expect(formatDsl(reparsed)).toBe(dslText); // byte round-trip
  });

  it('preserves constraint overrides on pure nature-lookup IRs (B02-L15)', () => {
    const dsl = 'intent: breeding_plan\nnature_up: speed\ntrade: forbid';
    const ir = parseDsl(dsl);

    expect(ir.constraints.forbidTrade).toBe(true);
    expect(ir.overrides.forbidTrade).toBe(true);

    const formatted = formatDsl(ir);
    expect(formatted).toBe(dsl); // override line is not silently dropped

    const reparsed = parseDsl(formatted);
    expect(reparsed.entities).toEqual(ir.entities);
    expect(reparsed.constraints).toEqual(ir.constraints);
  });

  it('exports DEFAULT_SETTINGS frozen so SessionSettings cannot be mutated (B02-L09)', () => {
    expect(Object.isFrozen(DEFAULT_SETTINGS)).toBe(true);
  });
});
