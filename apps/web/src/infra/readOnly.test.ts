import { describe, expect, it } from 'vitest';

import { assertReadOnlyCypher } from './readOnly';

describe('assertReadOnlyCypher', () => {
  it('allows read-only MATCH / RETURN / WITH / OPTIONAL MATCH', () => {
    expect(() => assertReadOnlyCypher('MATCH (p:Pokemon) RETURN p.slug LIMIT 5')).not.toThrow();
    expect(() => assertReadOnlyCypher('OPTIONAL MATCH (p)-[:IN_EGG_GROUP]->(e) WITH p, e RETURN p')).not.toThrow();
  });

  it('rejects every write or schema clause', () => {
    for (const cypher of [
      'CREATE (:Pokemon { slug: "x" })',
      'MERGE (p:Pokemon { slug: "x" })',
      'MATCH (p) SET p.slug = "x"',
      'MATCH (p) DELETE p',
      'MATCH (p) DETACH DELETE p',
      'DROP INDEX ON :Pokemon(slug)',
      'MATCH (p) REMOVE p.slug',
      'FOREACH (x IN [1] | CREATE (:X))',
      'LOAD CSV FROM "https://x" AS row RETURN row',
    ]) {
      expect(() => assertReadOnlyCypher(cypher), cypher).toThrowError(/READ_ONLY_VIOLATION|not allowed/);
    }
  });

  it('is case-insensitive', () => {
    expect(() => assertReadOnlyCypher('match (p) delete p')).toThrowError(/not allowed/);
  });
});
