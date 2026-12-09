// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { formatCell, MAX_CELL_CHARS, MAX_RESULT_COLUMNS, toResultTable } from './cypher-result';
import type { CypherResultView, ResultTable } from './cypher-result';

function expectTable(view: CypherResultView): ResultTable {
  if ('raw' in view) throw new Error(`expected a table, received raw: ${view.raw}`);
  return view;
}

function repeat(char: string, count: number): string {
  return new Array(count + 1).join(char);
}

describe('toResultTable', () => {
  it('unions record keys in stable first-seen order and fills missing cells with null', () => {
    const table = expectTable(
      toResultTable([
        { slug: 'adamant', name: 'Adamant' },
        { slug: 'jolly', tone: 'speedy' },
      ])
    );

    expect(table.columns).toEqual(['slug', 'name', 'tone']);
    expect(table.rows).toEqual([
      ['adamant', 'Adamant', 'null'],
      ['jolly', 'null', 'speedy'],
    ]);
  });

  it('caps wide records at 12 columns', () => {
    const wide = Object.fromEntries(
      Array.from({ length: 15 }, (_unused, index) => [`key${index}`, index])
    );

    const table = expectTable(toResultTable([wide]));

    expect(table.columns).toHaveLength(MAX_RESULT_COLUMNS);
    expect(table.columns[0]).toBe('key0');
    expect(table.columns[MAX_RESULT_COLUMNS - 1]).toBe('key11');
    expect(table.rows[0]).toHaveLength(MAX_RESULT_COLUMNS);
  });

  it('renders an array of primitives in a single value column', () => {
    const table = expectTable(toResultTable([1, 'two', true]));

    expect(table.columns).toEqual(['value']);
    expect(table.rows).toEqual([['1'], ['two'], ['true']]);
  });

  it('JSON-stringifies nested objects and arrays per cell', () => {
    const table = expectTable(
      toResultTable([{ meta: { hop: 2 }, tags: ['water1', 'field'], note: null }])
    );

    expect(table.columns).toEqual(['meta', 'tags', 'note']);
    expect(table.rows).toEqual([['{"hop":2}', '["water1","field"]', 'null']]);
  });

  it('truncates long cell strings with an ellipsis', () => {
    const long = repeat('z', MAX_CELL_CHARS + 50);
    const table = expectTable(toResultTable([{ text: long }]));

    const cell = table.rows[0]?.[0] ?? '';
    expect(cell).toHaveLength(MAX_CELL_CHARS + 1);
    expect(cell.endsWith('…')).toBe(true);
    expect(cell).toBe(`${long.slice(0, MAX_CELL_CHARS)}…`);
  });

  it('renders a plain object as key/value rows', () => {
    const table = expectTable(toResultTable({ slug: 'adamant', name: 'Adamant', weight: 1 }));

    expect(table.columns).toEqual(['key', 'value']);
    expect(table.rows).toEqual([
      ['slug', 'adamant'],
      ['name', 'Adamant'],
      ['weight', '1'],
    ]);
  });

  it('renders an empty array as an empty table', () => {
    const table = expectTable(toResultTable([]));

    expect(table.columns).toEqual([]);
    expect(table.rows).toEqual([]);
  });

  it('returns raw strings for non-object values', () => {
    expect(toResultTable('plain text')).toEqual({ raw: 'plain text' });
    expect(toResultTable(42)).toEqual({ raw: '42' });
    expect(toResultTable(null)).toEqual({ raw: 'null' });
    expect(toResultTable(undefined)).toEqual({ raw: 'undefined' });
  });

  it('never throws on cyclic objects and marks the cycle', () => {
    const cyclic: Record<string, unknown> = { name: 'loop' };
    cyclic.self = cyclic;

    expect(() => toResultTable(cyclic)).not.toThrow();

    const table = expectTable(toResultTable([cyclic]));
    expect(table.columns).toEqual(['name', 'self']);
    expect(table.rows).toEqual([['loop', '{"name":"loop","self":"[Circular]"}']]);
  });

  it('keeps cyclic cell rendering non-throwing inside a plain object', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;

    const table = expectTable(toResultTable(cyclic));
    expect(table.rows).toEqual([['self', '{"self":"[Circular]"}']]);
  });

  it('handles BigInt and function cells without throwing', () => {
    const fn = (): number => 7;
    const table = expectTable(toResultTable([{ big: BigInt('9007199254740993'), fn }]));

    expect(table.rows[0]?.[0]).toBe('9007199254740993');
    expect(table.rows[0]?.[1]).toContain('=> 7');
  });
});

describe('formatCell', () => {
  it('normalizes null and undefined to the literal null', () => {
    expect(formatCell(null)).toBe('null');
    expect(formatCell(undefined)).toBe('null');
  });

  it('stringifies booleans and numbers', () => {
    expect(formatCell(false)).toBe('false');
    expect(formatCell(0)).toBe('0');
  });

  it('serializes deeply nested structures without throwing', () => {
    const deep = { a: [{ b: { c: 'd' } }] };
    expect(formatCell(deep)).toBe('{"a":[{"b":{"c":"d"}}]}');
  });
});
