import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../contracts/query-ir.js';
import { parseDsl } from '../dsl/parser.js';
import { compileQueryToCypher, CompilerError } from './cypher-compiler.js';
import { assertReadOnlyCypher, ReadOnlyCypherError } from './read-only-guard.js';

describe('packages/core/src/compiler', () => {
  it('rejects all write and schema-mutating Cypher clauses', () => {
    const forbidden = [
      'CREATE (:Pokemon { slug: "mew" })',
      'MATCH (p:Pokemon) MERGE (p)-[:EVOLVES_TO]->(p)',
      'MATCH (p:Pokemon) SET p.canBreed = true RETURN p',
      'MATCH (p:Pokemon) DELETE p',
      'MATCH (p:Pokemon) DETACH DELETE p',
      'DROP INDEX ON :Pokemon(slug)',
      'MATCH (p:Pokemon) REMOVE p.region RETURN p',
      'MATCH (p:Pokemon) RETURN p; CREATE (:Pokemon { slug: "x" })',
    ];

    for (const q of forbidden) {
      expect(() => assertReadOnlyCypher(q)).toThrow(ReadOnlyCypherError);
    }
  });

  it('allows read-only Cypher 25 queries including string literals containing keyword words', () => {
    const safe =
      'MATCH (p:Pokemon { slug: "pichu" }) WHERE p.name <> "CREATE" RETURN p.slug AS slug';
    expect(assertReadOnlyCypher(safe)).toBe(safe);
  });

  it('rejects write clauses smuggled through backtick-quoted identifiers (B02-H01)', () => {
    const forbidden = [
      "MATCH (n) WITH n AS `a'b` CREATE (m) RETURN m", // string quote hidden inside backticks
      'MATCH (n) WITH n AS `a//b` CREATE (m) RETURN m', // line-comment marker hidden inside backticks
      'MATCH (n) WITH n AS `a/*b` CREATE (m) RETURN m', // block-comment marker hidden inside backticks
      'MATCH (n) WITH n AS `a``b` CREATE (m) RETURN m', // doubled-backtick escape inside backticks
      'MATCH (n) WITH n AS `a;b` CREATE (m) RETURN m', // statement separator hidden inside backticks
    ];
    for (const q of forbidden) {
      expect(() => assertReadOnlyCypher(q)).toThrow(ReadOnlyCypherError);
    }
  });

  it('rejects CR-only line-comment smuggling and nested-looking block comments (B02-H01)', () => {
    // A lone \r is a comment terminator only for some Cypher lexers; Relate
    // keeps the comment open. The guard ends the comment at \r anyway, so it
    // over-rejects this vector instead of trusting the runner's lexer.
    expect(() => assertReadOnlyCypher('MATCH (n) // harmless\rCREATE (x) RETURN x')).toThrow(
      ReadOnlyCypherError
    );
    expect(() => assertReadOnlyCypher('MATCH (n) // harmless\r\nCREATE (x) RETURN x')).toThrow(
      ReadOnlyCypherError
    );
    // Guard ends block comments at the first closing marker, so a runner
    // without nested-comment support can never see live code the guard missed.
    expect(() => assertReadOnlyCypher('MATCH (n) /* c /* d */ DELETE (n) RETURN n */')).toThrow(
      ReadOnlyCypherError
    );
    expect(() => assertReadOnlyCypher('match (n) create (m) return n')).toThrow(ReadOnlyCypherError);
  });

  it('rejects statement prefixes and clauses outside the read-only allowlist (B02-H01)', () => {
    const forbidden = [
      'EXPLAIN MATCH (n:Pokemon) RETURN n',
      'PROFILE MATCH (n:Pokemon) RETURN n',
      'USE pokedex MATCH (n:Pokemon) RETURN n',
      'CYPHER 25 MATCH (n:Pokemon) RETURN n',
      'MATCH (n:Pokemon) RETURN n UNION MATCH (m:Pokemon) RETURN m',
      'MATCH (n) FOREACH (x IN [1] | CREATE (m)) RETURN n',
      'MATCH (n) CALL db.schema.visualization() RETURN n',
      "LOAD CSV WITH HEADERS FROM 'file:///x.csv' AS row MATCH (n) RETURN n",
      'SHOW DATABASES',
    ];
    for (const q of forbidden) {
      expect(() => assertReadOnlyCypher(q)).toThrow(ReadOnlyCypherError);
    }
  });

  it('allows legitimate backtick-quoted identifiers, comments, and multi-line Cypher (no false positives)', () => {
    const safe = [
      'MATCH (p:`Pokemon`) WHERE p.`slug` = "pichu" RETURN p.slug AS slug',
      'MATCH (n:Pokemon) WHERE n.slug = `DROP` RETURN n', // keyword-like escaped identifier
      'MATCH (n) WITH n AS `a``b` RETURN n', // doubled-backtick escape without a write
      'MATCH (n) RETURN n // trailing comment with no line break',
      'MATCH (n) /* plain block comment */ RETURN n',
      'MATCH (n:Pokemon)\nOPTIONAL MATCH (n)-[e:EVOLVES_TO]->(m:Pokemon)\nWHERE e.requiresTrade = false\nRETURN n.slug AS slug, m.slug AS mate\nORDER BY slug\nLIMIT 10',
    ];
    for (const q of safe) {
      expect(() => assertReadOnlyCypher(q)).not.toThrow();
    }
  });

  it('throws CompilerError on abstain intent (short-circuit invariant)', () => {
    const ir = parseDsl('intent: abstain\nreason: battle_stats', DEFAULT_SETTINGS);
    expect(() => compileQueryToCypher(ir)).toThrow(CompilerError);
  });

  it('compiles breeding_plan target_plan across 1..3 hops and Mirror Herb', () => {
    const ir = parseDsl(
      'intent: breeding_plan\ntarget: Squirtle\nmove: Dragon Dance\nmirror_herb: allow\nability: hidden\nnature: Modest',
      DEFAULT_SETTINGS
    );
    const plan = compileQueryToCypher(ir);
    expect(plan.intent).toBe('breeding_plan');
    expect(plan.subMode).toBe('target_plan');
    expect(plan.queries.some((q) => q.name === 'mirror_herb_donors')).toBe(true);
    expect(plan.queries.some((q) => q.name === 'classic_1_hop')).toBe(true);
    expect(plan.queries.some((q) => q.name === 'classic_2_hop')).toBe(true);
    expect(plan.queries.some((q) => q.name === 'classic_3_hop')).toBe(true);
    expect(plan.queries.some((q) => q.name === 'target_abilities')).toBe(true);
    expect(plan.queries.some((q) => q.name === 'nature_by_slug')).toBe(true);
    for (const q of plan.queries) {
      expect(() => assertReadOnlyCypher(q.cypher)).not.toThrow();
    }
  });

  it('compiles classic_3_hop without a truncating LIMIT so the solver ranks 100% of valid solutions', () => {
    // B02-B01 regression: a hard row cap ordered by donor/bridge slugs silently dropped
    // valid 3-hop donor families before the CORE.3-R ranking could see them.
    const plan = compileQueryToCypher(
      parseDsl('intent: breeding_plan\ntarget: Squirtle\nmove: Fake Out', DEFAULT_SETTINGS)
    );
    const threeHop = plan.queries.find((q) => q.name === 'classic_3_hop');
    expect(threeHop).toBeDefined();
    // Deterministic row input order for cross-runtime parity, but no row cap.
    expect(threeHop!.cypher).toContain('ORDER BY');
    // Lower-hop donor families are excluded at execution time so the 3-hop
    // enumeration stays bounded on wide moves (solver fills this parameter).
    expect(threeHop!.cypher).toContain('NOT d.baseStageSlug IN $excludeDonors');
    expect(threeHop!.params.excludeDonors).toEqual([]);
    for (const q of plan.queries) {
      expect(q.cypher).not.toMatch(/\bLIMIT\s+\d+/i);
    }
  });

  it('compiles breeding_plan partner_compat, hatch_booster, and nature_lookup', () => {
    const partnerPlan = compileQueryToCypher(
      parseDsl('intent: breeding_plan\ntarget: Horsea\npartner: Squirtle', DEFAULT_SETTINGS)
    );
    expect(partnerPlan.subMode).toBe('partner_compat');
    expect(partnerPlan.params).toEqual({ target: 'horsea', partner: 'squirtle' });

    const boosterPlan = compileQueryToCypher(
      parseDsl('intent: breeding_plan\nhatch_booster: true', DEFAULT_SETTINGS)
    );
    expect(boosterPlan.subMode).toBe('hatch_booster');

    const naturePlan = compileQueryToCypher(
      parseDsl('intent: breeding_plan\nnature_up: speed\nnature_down: sp_atk', DEFAULT_SETTINGS)
    );
    expect(naturePlan.subMode).toBe('nature_lookup');
    expect(naturePlan.params).toEqual({
      natureUp: 'speed',
      natureDown: 'special-attack',
    });
  });

  it('compiles evolution_path with forbid_trade and forbid_evo_items predicates', () => {
    const ir = parseDsl(
      'intent: evolution_path\nfrom: Scyther\nto: Kleavor\ntrade: forbid\nevo_items: allow',
      DEFAULT_SETTINGS
    );
    const plan = compileQueryToCypher(ir);
    expect(plan.intent).toBe('evolution_path');
    expect(plan.cypher).toContain('e1.requiresTrade = false');
    expect(plan.cypher).not.toContain('e1.requiresItem = false');
  });

  it('compiles egg_bridge cleanly', () => {
    const ir = parseDsl('intent: egg_bridge\ngroup_a: Monster\ngroup_b: Water 1', DEFAULT_SETTINGS);
    const plan = compileQueryToCypher(ir);
    expect(plan.intent).toBe('egg_bridge');
    expect(plan.params).toEqual({ groupA: 'monster', groupB: 'water1' });
  });

  it('compiles evolution-chain queries with explicit deterministic ORDER BY (B02-M01)', () => {
    // Every multi-row evolution-chain query must be ordered so cross-runtime
    // row order can never decide tie outcomes in the solver.
    const evoPlan = compileQueryToCypher(
      parseDsl('intent: evolution_path\nfrom: Scyther', DEFAULT_SETTINGS)
    );
    for (const name of ['evo_1_step', 'evo_2_step', 'evo_3_step']) {
      const q = evoPlan.queries.find((entry) => entry.name === name);
      expect(q, name).toBeDefined();
      expect(q!.cypher).toContain('ORDER BY');
      expect(q!.cypher).toMatch(/ORDER BY path0Slug/);
    }

    const bridgePlan = compileQueryToCypher(
      parseDsl('intent: egg_bridge\ngroup_a: Monster\ngroup_b: Water 1', DEFAULT_SETTINGS)
    );
    const family = bridgePlan.queries.find((q) => q.name === 'family_evolutions');
    expect(family).toBeDefined();
    expect(family!.cypher).toContain('ORDER BY baseSlug');

    const boosterPlan = compileQueryToCypher(
      parseDsl('intent: breeding_plan\nhatch_booster: true', DEFAULT_SETTINGS)
    );
    const boosterEvo = boosterPlan.queries.find((q) => q.name === 'hatch_booster_evolutions');
    expect(boosterEvo).toBeDefined();
    expect(boosterEvo!.cypher).toContain('ORDER BY baseSlug');

    const directPlan = compileQueryToCypher(
      parseDsl('intent: breeding_plan\ntarget: Squirtle', DEFAULT_SETTINGS)
    );
    const allEvos = directPlan.queries.find((q) => q.name === 'all_evolutions');
    expect(allEvos).toBeDefined();
    expect(allEvos!.cypher).toContain('ORDER BY');
  });
});
