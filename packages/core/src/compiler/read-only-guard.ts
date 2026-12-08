export class ReadOnlyCypherError extends Error {
  readonly clause?: string;

  constructor(message: string, clause?: string) {
    super(message);
    this.name = 'ReadOnlyCypherError';
    if (clause !== undefined) {
      this.clause = clause;
    }
  }
}

/**
 * Cypher 25 keywords permitted inside a strictly read-only query: the read
 * clause set from `domain-dsl-and-contracts` §3.3 (MATCH / OPTIONAL MATCH /
 * WHERE / WITH / RETURN / ORDER BY / LIMIT, plus UNWIND / SKIP / DISTINCT)
 * and expression-level keywords that are legal inside those clauses and can
 * never introduce a write. Words in neither keyword set are identifiers.
 */
const ALLOWED_KEYWORDS: ReadonlySet<string> = new Set([
  'MATCH', 'OPTIONAL', 'WHERE', 'WITH', 'RETURN', 'UNWIND', 'AS', 'DISTINCT',
  'ORDER', 'BY', 'LIMIT', 'SKIP',
  'ASC', 'ASCENDING', 'DESC', 'DESCENDING',
  'AND', 'OR', 'XOR', 'NOT', 'IN', 'IS', 'NULL', 'TRUE', 'FALSE',
  'CASE', 'WHEN', 'THEN', 'ELSE', 'END',
  'ALL', 'ANY', 'NONE', 'SINGLE', 'COUNT', 'EXISTS', 'CONTAINS', 'STARTS', 'ENDS',
]);

/** A read-only statement may only be led by these clauses (§3.3 clause set). */
const ALLOWED_LEADING_KEYWORDS: ReadonlySet<string> = new Set([
  'MATCH', 'OPTIONAL', 'UNWIND', 'WITH', 'RETURN',
]);

/**
 * Cypher reserved / administrative keywords rejected anywhere in the query:
 * write and schema clauses (CREATE, MERGE, SET, DELETE, DETACH, REMOVE, DROP,
 * FOREACH, INSERT, INDEX, CONSTRAINT, ...), procedure and loader clauses
 * (CALL, LOAD CSV), statement prefixes and composition (EXPLAIN, PROFILE,
 * USE, UNION, CYPHER), administration clauses (SHOW, GRANT, DATABASE, ...),
 * and the remaining reserved words (ON, USING, START, UNIQUE, IF, VALUES).
 * Backtick-quoted identifiers are stripped before scanning, so `` `DROP` ``
 * used as a plain identifier stays legal. Reserved words used unquoted as
 * identifiers or hints (`n.set`, `USING INDEX`) are rejected too: real
 * Cypher requires backticks for reserved-word identifiers, so this is an
 * accepted safe-direction over-reject.
 */
const FORBIDDEN_KEYWORDS: ReadonlySet<string> = new Set([
  'CREATE', 'MERGE', 'SET', 'DELETE', 'DETACH', 'REMOVE', 'DROP', 'FOREACH',
  'INSERT', 'VALUES',
  'CALL', 'LOAD', 'CSV',
  'UNION', 'USE', 'EXPLAIN', 'PROFILE', 'CYPHER',
  'INDEX', 'CONSTRAINT', 'ASSERT', 'SHOW', 'USING', 'UNIQUE', 'IF',
  'GRANT', 'REVOKE', 'DENY', 'ALTER', 'ENABLE', 'DISABLE', 'RENAME',
  'REALLOCATE', 'DEPLOY', 'ROLE', 'ROLES', 'USER', 'USERS', 'PRIVILEGES',
  'DATABASE', 'DATABASES', 'SERVER', 'SERVERS', 'ADMIN', 'SYSTEM',
  'KILL', 'TERMINATE', 'STOP', 'START', 'PAUSE', 'RESUME', 'RESET', 'LINK',
  'WAIT', 'BEGIN', 'COMMIT', 'ROLLBACK', 'ON',
]);

const KEYWORD_TOKEN_RE = /[A-Za-z_][A-Za-z0-9_]*/g;
const REQUIRED_READ_CLAUSE_RE = /\b(MATCH|OPTIONAL\s+MATCH|RETURN|UNWIND)\b/i;

/**
 * Strips Cypher string literals, comments, and backtick-quoted identifiers so
 * clause checks inspect only real Cypher keywords. Every lexical region is
 * terminated at least as early as any downstream Cypher runner can terminate
 * it, so an early end can only over-reject, never under-reject:
 * - `//` line comments end at `\n`, `\r`, or EOF. Relate ends line comments
 *   only at `\n`, so a lone `\r` is conservative: the guard exposes trailing
 *   keywords to its own scanner while such a runner keeps them commented —
 *   a deliberate safe-direction over-reject against Neo4j-style lexers that
 *   do honor `\r` as a line break.
 * - Block comments (opened by slash-star) end at the FIRST closing
 *   star-slash; nesting is deliberately not recognized, because a runner
 *   without nested-comment support exposes everything up to the first
 *   closing marker as live code.
 * - Single/double-quoted strings end at the first unescaped matching quote.
 * - Backtick-quoted identifiers end at the first non-doubled backtick (a
 *   doubled backtick escapes one literal backtick). The gaps a doubler
 *   consumes are empty by construction, so a runner without escape support
 *   still exposes every write keyword the guard sees.
 */
function stripLiteralsAndComments(cypher: string): string {
  let out = '';
  let i = 0;
  while (i < cypher.length) {
    const ch = cypher[i]!;
    const next = cypher[i + 1];

    // Line comment: conservatively ended at any line break; Relate keeps
    // `//` comments open across a lone \r, so this can only over-reject.
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < cypher.length && cypher[i] !== '\n' && cypher[i] !== '\r') i++;
      out += ' ';
      continue;
    }

    // Block comment: ends at the first closing marker (never nested).
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < cypher.length && !(cypher[i] === '*' && cypher[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }

    // Single or double quoted string with backslash escapes.
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < cypher.length) {
        if (cypher[i] === '\\') {
          i += 2;
          continue;
        }
        if (cypher[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      out += ' "" ';
      continue;
    }

    // Backtick-quoted identifier; a doubled backtick escapes a literal one.
    if (ch === '`') {
      i++;
      while (i < cypher.length) {
        if (cypher[i] === '`') {
          if (cypher[i + 1] === '`') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      out += ' ';
      continue;
    }

    out += ch;
    i++;
  }
  return out;
}

/**
 * Verifies that a Cypher 25 query is strictly read-only. After stripping
 * literals, comments, and backtick identifiers, the statement must be led by
 * a read clause, every recognized Cypher keyword must belong to the §3.3
 * read-only allowlist, and multi-statement input (`;`) is rejected.
 */
export function assertReadOnlyCypher(cypher: string): string {
  const trimmed = cypher.trim();
  if (!trimmed) {
    throw new ReadOnlyCypherError('Cypher query cannot be empty.');
  }

  const stripped = stripLiteralsAndComments(trimmed);

  // Reject multi-statement injections (allow at most a single trailing semicolon)
  const withoutTrailingSemi = stripped.replace(/;\s*$/, '');
  if (withoutTrailingSemi.includes(';')) {
    throw new ReadOnlyCypherError('Multi-statement Cypher queries are prohibited.');
  }

  const keywords = withoutTrailingSemi.match(KEYWORD_TOKEN_RE) ?? [];
  const leading = keywords[0]?.toUpperCase();
  if (leading === undefined || !ALLOWED_LEADING_KEYWORDS.has(leading)) {
    throw new ReadOnlyCypherError(
      `Read-only Cypher guard rejected leading clause "${leading ?? ''}" ` +
        '(allowed: MATCH, OPTIONAL MATCH, UNWIND, WITH, RETURN).',
      leading
    );
  }

  for (const token of keywords) {
    const keyword = token.toUpperCase();
    if (ALLOWED_KEYWORDS.has(keyword)) continue;
    if (FORBIDDEN_KEYWORDS.has(keyword)) {
      throw new ReadOnlyCypherError(
        `Read-only Cypher guard rejected Cypher keyword "${keyword}" outside the read-only allowlist.`,
        keyword
      );
    }
    // Anything else is a plain identifier, label, property, or alias.
  }

  if (!REQUIRED_READ_CLAUSE_RE.test(withoutTrailingSemi)) {
    throw new ReadOnlyCypherError('Cypher query must contain a valid read clause (MATCH/RETURN).');
  }

  return trimmed;
}
