import { describe, expect, it } from 'vitest';
import { buildSynthCliArgs, parseSynthLauncherArgs } from './run-synth.mjs';

describe('scripts/synth-data/run-synth CLI args', () => {
  it('defaults to --cover 100 (full) and maps --cover 5 to pilot', () => {
    const def = parseSynthLauncherArgs([]);
    expect(def.cover).toBe(100);
    expect(def.mode).toBe('full');
    expect(buildSynthCliArgs(def)).toContain('100');

    const pilot = parseSynthLauncherArgs(['--cover', '5', '--verify-only']);
    expect(pilot.cover).toBe(5);
    expect(pilot.mode).toBe('pilot');
    expect(pilot.verifyOnly).toBe(true);
    expect(buildSynthCliArgs(pilot)).toEqual([
      '--import',
      './src/ts-resolve-hook.mjs',
      'src/pipeline/cli.ts',
      '--cover',
      '5',
      '--verify-only',
    ]);

    const fullWait = parseSynthLauncherArgs(['--cover=100', '--wait-offpeak', '--concurrency', '3']);
    expect(fullWait.cover).toBe(100);
    expect(fullWait.mode).toBe('full');
    expect(fullWait.waitOffPeak).toBe(true);
    expect(fullWait.concurrency).toBe(3);
  });

  it('rejects invalid coverage percentages, invalid concurrency, and unknown flags', () => {
    expect(() => parseSynthLauncherArgs(['--cover', '25'])).toThrow(/Invalid --cover/);
    expect(() => parseSynthLauncherArgs(['--concurrency', '8'])).toThrow(/Invalid --concurrency/);
    expect(() => parseSynthLauncherArgs(['--unknown'])).toThrow(/Unknown option/);
  });
});
