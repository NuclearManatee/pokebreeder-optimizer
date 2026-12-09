import { describe, expect, it } from 'vitest';

import { DEFAULT_MAX_TEXT_LENGTH, stripControlChars, toPlainText } from './sanitize';

describe('stripControlChars', () => {
  it('removes C0/C1 control characters but keeps newline and tab', () => {
    expect(stripControlChars('a\u0000b\u0007c\u000Bd\u001Fe\u007Ff\u0085g')).toBe('abcdefg');
    expect(stripControlChars('line one\nline two\tindented')).toBe('line one\nline two\tindented');
  });

  it('normalizes CRLF and lone CR to LF', () => {
    expect(stripControlChars('a\r\nb\rc')).toBe('a\nb\nc');
  });

  it('caps output at the default maximum with an ellipsis', () => {
    const output = stripControlChars('x'.repeat(DEFAULT_MAX_TEXT_LENGTH + 500));
    expect(output.length).toBe(DEFAULT_MAX_TEXT_LENGTH);
    expect(output.endsWith('\u2026')).toBe(true);
  });

  it('honors a custom maximum length', () => {
    expect(stripControlChars('abcdef', 4)).toBe('abc\u2026');
    expect(stripControlChars('abcd', 4)).toBe('abcd');
  });

  it('caps after stripping control characters', () => {
    expect(stripControlChars('a\u0000b\u0000c\u0000d', 3)).toBe('ab\u2026');
  });
});

describe('toPlainText', () => {
  it('sanitizes strings without escaping markup', () => {
    expect(toPlainText('target: <script>alert(1)</script>')).toBe(
      'target: <script>alert(1)</script>'
    );
    expect(toPlainText('a\u0000b')).toBe('ab');
  });

  it('handles null and undefined as empty strings', () => {
    expect(toPlainText(null)).toBe('');
    expect(toPlainText(undefined)).toBe('');
  });

  it('stringifies primitive values', () => {
    expect(toPlainText(42)).toBe('42');
    expect(toPlainText(false)).toBe('false');
  });

  it('serializes objects as sanitized JSON text', () => {
    expect(toPlainText({ move: '<b>', hops: 2 })).toBe('{"move":"<b>","hops":2}');
  });

  it('guards against circular references', () => {
    const circular: Record<string, unknown> = { name: 'loop' };
    circular.self = circular;
    const output = toPlainText(circular);
    expect(output).toContain('[Circular]');
    expect(output).toContain('loop');
  });

  it('caps long strings', () => {
    const output = toPlainText('y'.repeat(DEFAULT_MAX_TEXT_LENGTH + 10), 10);
    expect(output.length).toBe(10);
    expect(output.endsWith('\u2026')).toBe(true);
  });
});
