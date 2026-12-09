// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrastRatio } from '../lib/contrast';

const css = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');

function token(name: string): string {
  const match = css.match(new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{3,8})`));
  if (!match?.[1]) throw new Error(`Token --color-${name} not found in tokens.css`);
  return match[1];
}

describe('design token contrast (WCAG 2.2 AA)', () => {
  const pairs: Array<[string, string, string]> = [
    ['ink-on-cyan', 'deck-cyan', 'terminal ink on cyan deck'],
    ['ink-light', 'deck-cobalt', 'light ink on cobalt deck'],
    ['crt-text', 'crt-bg', 'amber CRT text'],
    ['crt-muted', 'crt-bg', 'amber CRT muted text'],
    ['scope-text', 'scope-bg', 'phosphor scope text'],
    ['ink-on-warn', 'status-warn', 'ink on warning banner'],
    ['ink-light', 'chassis-bg', 'body text on chassis'],
    ['ink-muted', 'chassis-surface', 'muted text on surface'],
  ];

  for (const [fg, bg, label] of pairs) {
    it(`${label} is >= 4.5:1`, () => {
      expect(contrastRatio(token(fg), token(bg))).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('documents why white ink is banned on the cyan deck (< 4.5:1)', () => {
    expect(contrastRatio('#ffffff', token('deck-cyan'))).toBeLessThan(4.5);
  });
});
