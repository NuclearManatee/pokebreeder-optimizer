import { describe, expect, it } from 'vitest';

import { assertReadOnlyCypher, assertSafeQueryRequest, type SafeQueryParams } from './readOnly';
import { InfraError } from './errors';

function expectViolation(cypher: string): void {
  try {
    assertReadOnlyCypher(cypher);
  } catch (err) {
    expect(err, cypher).toBeInstanceOf(InfraError);
    expect((err as InfraError).code, cypher).toBe('READ_ONLY_VIOLATION');
    return;
  }
  throw new Error(`Expected READ_ONLY_VIOLATION for: ${cypher}`);
}

describe('assertReadOnlyCypher', () => {
  it('allows read-only MATCH / RETURN / WITH / OPTIONAL MATCH', () => {
    expect(() => assertReadOnlyCypher('MATCH (p:Pokemon) RETURN p.slug LIMIT 5')).not.toThrow();
    expect(() =>
      assertReadOnlyCypher('OPTIONAL MATCH (p)-[:IN_EGG_GROUP]->(e) WITH p, e RETURN p'),
    ).not.toThrow();
    expect(() => assertReadOnlyCypher('UNWIND [1, 2] AS x RETURN x')).not.toThrow();
    expect(() => assertReadOnlyCypher('MATCH (n) RETURN n;')).not.toThrow();
  });

  it('rejects every write or schema clause', () => {
    for (const cypher of [
      'CREATE (:Pokemon { slug: "x" })',
      'MERGE (p:Pokemon { slug: "x" })',
      'MATCH (p) SET p.slug = "x"',
      'MATCH (p) DELETE p',
      'MATCH (p) DETACH DELETE p',
      'DROP INDEX ON :Pokemon(slug)',
      'CREATE INDEX ON :Pokemon(slug)',
      'MATCH (p) REMOVE p.slug',
      'FOREACH (x IN [1] | CREATE (:X))',
      'LOAD CSV FROM "https://x" AS row RETURN row',
    ]) {
      expectViolation(cypher);
    }
  });

  it('rejects every CALL procedure, including dbms/db/apoc (R2-B07a1-2)', () => {
    for (const cypher of [
      'CALL db.labels()',
      'CALL dbms.components()',
      'CALL dbms.listConfig()',
      'CALL db.ping()',
      'CALL apoc.periodic.iterate("MATCH (n) RETURN n", "DELETE n", {})',
      'CALL gds.pageRank.stream("graph") YIELD nodeId',
      'call dbms.components() YIELD name',
    ]) {
      expectViolation(cypher);
    }
  });

  it('rejects every LOAD clause (SEC-F1)', () => {
    expectViolation('LOAD CSV WITH HEADERS FROM "https://x" AS row RETURN row');
    expectViolation('LOAD DATA FROM "file:///etc/passwd" AS row RETURN row');
  });

  it('rejects multi-statement injections', () => {
    expectViolation('MATCH (n) RETURN n; MATCH (m) DELETE m');
    expectViolation('MATCH (n) RETURN n; CREATE (:Injected)');
    expectViolation('RETURN 1; CALL dbms.components()');
  });

  it('rejects statement-level administration and composition', () => {
    for (const cypher of [
      'USE neo4j MATCH (n) RETURN n',
      'SHOW DATABASES',
      'EXPLAIN MATCH (n) RETURN n',
      'PROFILE MATCH (n) RETURN n',
      'MATCH (n) RETURN n UNION MATCH (m) DELETE m',
    ]) {
      expectViolation(cypher);
    }
  });

  it('strips comments before scanning, so commented keywords cannot smuggle or over-reject', () => {
    // A blocked keyword hidden in a block comment must not reach the engine.
    expectViolation('CALL/*x*/db.labels()');
    expectViolation('CALL /*x*/ dbms.components()');
    // Legitimate queries containing comments must stay allowed.
    expect(() => assertReadOnlyCypher('MATCH (n) /* CALL dbms.anything() */ RETURN n')).not.toThrow();
    expect(() => assertReadOnlyCypher('MATCH (n) RETURN n // CALL dbms.bomb()')).not.toThrow();
  });

  it('rejects keywords hidden behind stripped literals are treated as literals (no over-reject)', () => {
    expect(() => assertReadOnlyCypher(`RETURN 'DROP TABLE users' AS literal`)).not.toThrow();
    expect(() => assertReadOnlyCypher('MATCH (p) WHERE p.slug = "SET x=1" RETURN p')).not.toThrow();
  });

  it('is case-insensitive', () => {
    expectViolation('match (p) delete p');
    expectViolation('Match (p) Set p.slug = "x"');
  });

  it('rejects an empty query', () => {
    expectViolation('');
    expectViolation('   ');
  });
});

describe('assertSafeQueryRequest (SEC-F6 worker boundary)', () => {
  it('accepts a valid query with scalar and list params', () => {
    expect(() => assertSafeQueryRequest('MATCH (p) WHERE p.slug = $slug RETURN p', { slug: 'pikachu' })).not.toThrow();
    expect(() =>
      assertSafeQueryRequest('MATCH (p) WHERE p.slug IN $slugs RETURN p', { slugs: ['pikachu', 'raichu'] }),
    ).not.toThrow();
    expect(() => assertSafeQueryRequest('MATCH (n) RETURN n LIMIT $n', { n: 5 })).not.toThrow();
    expect(() => assertSafeQueryRequest('MATCH (n) RETURN n')).not.toThrow();
  });

  it('rejects a non-string or oversized Cypher payload', () => {
    expect(() => assertSafeQueryRequest(42 as unknown as string, undefined)).toThrowError(InfraError);
    expect(() => assertSafeQueryRequest(null as unknown as string, undefined)).toThrowError(InfraError);
    expect(() =>
      assertSafeQueryRequest({ toString: 'MATCH (n) RETURN n' } as unknown as string, undefined),
    ).toThrowError(InfraError);
    expect(() => assertSafeQueryRequest('MATCH (n) RETURN n /* pad */'.padEnd(64 * 1024, 'x'), undefined)).toThrowError(
      InfraError,
    );
  });

  it('rejects hostile write Cypher before it reaches the engine', () => {
    expect(() => assertSafeQueryRequest('MATCH (n) DETACH DELETE n', undefined)).toThrowError(InfraError);
    expect(() => assertSafeQueryRequest('CALL dbms.components()', undefined)).toThrowError(InfraError);
  });

  it('rejects params that are not a plain object', () => {
    expect(() => assertSafeQueryRequest('MATCH (n) RETURN n', null as unknown as SafeQueryParams)).toThrowError(
      InfraError,
    );
    expect(() => assertSafeQueryRequest('MATCH (n) RETURN n', [1, 2] as unknown as SafeQueryParams)).toThrowError(
      InfraError,
    );
    expect(() => assertSafeQueryRequest('MATCH (n) RETURN n', 'slug' as unknown as SafeQueryParams)).toThrowError(
      InfraError,
    );
    expect(() => assertSafeQueryRequest('MATCH (n) RETURN n', 7 as unknown as SafeQueryParams)).toThrowError(InfraError);
  });

  it('rejects non-JSON-serializable and hostile param values', () => {
    expect(() =>
      assertSafeQueryRequest('MATCH (n) RETURN n', {
        fn: () => 'payload',
      } as unknown as SafeQueryParams),
    ).toThrowError(InfraError);
    expect(() => assertSafeQueryRequest('MATCH (n) RETURN n', { big: 10n } as unknown as SafeQueryParams)).toThrowError(
      InfraError,
    );
    expect(() =>
      assertSafeQueryRequest('MATCH (n) RETURN n', { nested: { deep: true } } as unknown as SafeQueryParams),
    ).toThrowError(InfraError);
    expect(() =>
      assertSafeQueryRequest('MATCH (n) RETURN n', { notANumber: Number.NaN } as unknown as SafeQueryParams),
    ).toThrowError(InfraError);
  });

  it('caps the number of params', () => {
    const tooMany: Record<string, string> = {};
    for (let i = 0; i < 200; i += 1) tooMany[`p${i}`] = 'x';
    expect(() => assertSafeQueryRequest('MATCH (n) RETURN n', tooMany)).toThrowError(InfraError);
  });

  it('rejects a non-array nested list two levels deep', () => {
    expect(() =>
      assertSafeQueryRequest('MATCH (n) RETURN n', { rows: [[1, 2], [3, 4]] } as unknown as SafeQueryParams),
    ).not.toThrow();
    expect(() =>
      assertSafeQueryRequest('MATCH (n) RETURN n', { rows: [[[1]]] } as unknown as SafeQueryParams),
    ).toThrowError(InfraError);
  });
});
