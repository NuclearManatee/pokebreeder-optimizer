/**
 * Pure presentation normalizer for `BreederEnginePort.runReadOnlyCypher()` output.
 * The engine returns `unknown` (Relate row records today, opaque JSON tomorrow), so
 * the Cypher Console never assumes a shape: this module turns any value into either
 * a uniform `columns`/`rows` table or a single raw string.
 *
 * Invariants (`step-b08a-ui-eyes-mock` D7):
 * - never throws, not even for cyclic or hostile objects;
 * - stable first-seen column order, capped at `MAX_RESULT_COLUMNS`;
 * - nested objects/arrays are JSON-stringified per cell and truncated;
 * - `null` renders as the literal `null`.
 */

export interface ResultTable {
  columns: string[];
  rows: string[][];
}

export type CypherResultView = ResultTable | { raw: string };

/** Union-of-keys cap so one wide record cannot blow up the table layout. */
export const MAX_RESULT_COLUMNS = 12;

/** Per-cell character budget before truncation with an ellipsis. */
export const MAX_CELL_CHARS = 200;

const CIRCULAR_MARKER = '[Circular]';
const UNSERIALIZABLE_MARKER = '[Unserializable value]';

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * JSON.stringify wrapper that tolerates cycles, BigInt, functions, symbols and
 * anything else JSON cannot represent. Never throws.
 */
function safeStringify(value: unknown): string {
  const ancestors = new WeakSet<object>();
  try {
    const json = JSON.stringify(value, (_key: string, candidate: unknown): unknown => {
      if (typeof candidate === 'bigint') return candidate.toString();
      if (typeof candidate === 'function' || typeof candidate === 'symbol') return String(candidate);
      if (typeof candidate === 'object' && candidate !== null) {
        if (ancestors.has(candidate)) return CIRCULAR_MARKER;
        ancestors.add(candidate);
      }
      return candidate;
    });
    return json ?? String(value);
  } catch {
    return UNSERIALIZABLE_MARKER;
  }
}

function truncate(text: string): string {
  if (text.length <= MAX_CELL_CHARS) return text;
  return `${text.slice(0, MAX_CELL_CHARS)}…`;
}

/** Renders one table cell. `null`/`undefined` become `null`; objects become JSON. */
export function formatCell(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') return truncate(value);
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return truncate(String(value));
  }
  if (typeof value === 'function' || typeof value === 'symbol') return truncate(String(value));
  return truncate(safeStringify(value));
}

function arrayToTable(items: readonly unknown[]): ResultTable {
  const columns: string[] = [];
  const seen = new Set<string>();
  let hasPrimitive = false;

  for (const item of items) {
    if (!isRecordValue(item)) {
      hasPrimitive = true;
      continue;
    }
    for (const key of Object.keys(item)) {
      if (seen.has(key)) continue;
      if (columns.length >= MAX_RESULT_COLUMNS) continue;
      seen.add(key);
      columns.push(key);
    }
  }

  if (hasPrimitive && !seen.has('value') && columns.length < MAX_RESULT_COLUMNS) {
    seen.add('value');
    columns.push('value');
  }

  const rows = items.map((item) =>
    columns.map((column) => {
      if (isRecordValue(item)) {
        return Object.prototype.hasOwnProperty.call(item, column)
          ? formatCell(item[column])
          : 'null';
      }
      return column === 'value' ? formatCell(item) : 'null';
    })
  );

  return { columns, rows };
}

function recordToTable(record: Record<string, unknown>): ResultTable {
  return {
    columns: ['key', 'value'],
    rows: Object.keys(record).map((key) => [key, formatCell(record[key])]),
  };
}

/**
 * Normalizes arbitrary engine output into a renderable table.
 *
 * - array of records -> union of keys (first-seen order, max 12 columns)
 * - array of primitives -> one `value` column
 * - plain object -> `key` / `value` rows
 * - primitive / function / symbol -> `{ raw: String(value) }`
 */
export function toResultTable(value: unknown): CypherResultView {
  try {
    if (Array.isArray(value)) return arrayToTable(value);
    if (isRecordValue(value)) return recordToTable(value);
    return { raw: String(value) };
  } catch {
    return { raw: safeStringify(value) };
  }
}
