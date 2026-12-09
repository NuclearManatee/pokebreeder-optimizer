/**
 * Pure text sanitizers for terminal and trace surfaces (B08a).
 *
 * These helpers never produce HTML: callers must render their return value as
 * React text nodes. C0/C1 control characters (except newline and tab) are
 * stripped, CRLF is normalized to LF, and the result is capped with an ellipsis.
 */

export const DEFAULT_MAX_TEXT_LENGTH = 4000;

const ELLIPSIS = '\u2026';
const CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

function capLength(text: string, maxLength: number): string {
  if (maxLength <= 0) return '';
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(0, maxLength - 1))}${ELLIPSIS}`;
}

/** Normalizes CRLF/CR, strips C0/C1 controls except `\n` and `\t`, and caps length. */
export function stripControlChars(input: string, maxLength: number = DEFAULT_MAX_TEXT_LENGTH): string {
  const normalized = input.replace(/\r\n?/g, '\n');
  return capLength(normalized.replace(CONTROL_CHAR_PATTERN, ''), maxLength);
}

/**
 * Renders any unknown value as a safe plain string. Strings are sanitized
 * directly; other values are JSON-serialized with a cycle guard, then sanitized.
 */
export function toPlainText(input: unknown, maxLength: number = DEFAULT_MAX_TEXT_LENGTH): string {
  if (typeof input === 'string') return stripControlChars(input, maxLength);
  if (input === null || input === undefined) return '';
  if (
    typeof input === 'number' ||
    typeof input === 'boolean' ||
    typeof input === 'bigint'
  ) {
    return stripControlChars(String(input), maxLength);
  }

  try {
    const seen = new WeakSet<object>();
    const json = JSON.stringify(input, (_key, value: unknown) => {
      if (typeof value === 'bigint') return value.toString();
      if (value !== null && typeof value === 'object') {
        if (seen.has(value)) return '[Circular]';
        seen.add(value);
      }
      return value;
    });
    return stripControlChars(json ?? '', maxLength);
  } catch {
    return stripControlChars(String(input), maxLength);
  }
}
