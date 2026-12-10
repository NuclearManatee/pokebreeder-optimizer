import { InfraError } from './errors';

/**
 * Fail-closed guard for user-supplied Cypher (Cypher Console, diag harness).
 * Hydration statements are executed internally and never pass through here.
 * Deliberately conservative: any write/schema/procedure clause is rejected.
 */
const WRITE_CLAUSE =
  /\b(CREATE|MERGE|SET|DELETE|DETACH|DROP|REMOVE|ALTER|FOREACH|LOAD\s+CSV|CALL\s+DB\.|CALL\s+APOC\.)\b/i;

export function assertReadOnlyCypher(cypher: string): void {
  const match = cypher.match(WRITE_CLAUSE);
  if (match) {
    throw new InfraError('READ_ONLY_VIOLATION', `Write clause "${match[1]}" is not allowed in read-only queries`);
  }
}
