import { describe, expect, it } from 'vitest';

import {
  appendRun,
  createAutomation,
  isDue,
  summarizeRuns7d,
  MAX_RUN_HISTORY,
  MIN_INTERVAL_MINUTES,
  type Automation,
  type AutomationRun,
} from './automations';

const NOW = 1_750_000_000_000;
const MINUTE = 60_000;

function automation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: 'auto-1',
    name: 'Test',
    prompt: 'decime algo',
    intervalMinutes: 10,
    enabled: true,
    createdAt: NOW,
    lastRunAt: null,
    ...overrides,
  };
}

function run(overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id: 'run-1',
    automationId: 'auto-1',
    automationName: 'Test',
    at: NOW,
    ok: true,
    output: 'ok',
    ...overrides,
  };
}

describe('isDue', () => {
  it('fires after one full interval since the last run', () => {
    const a = automation({ lastRunAt: NOW - 10 * MINUTE });
    expect(isDue(a, NOW)).toBe(true);
  });

  it('never fires while disabled', () => {
    const a = automation({ enabled: false, lastRunAt: NOW - 60 * MINUTE });
    expect(isDue(a, NOW)).toBe(false);
  });

  it('waits a full interval from creation when it never ran', () => {
    const fresh = automation({ createdAt: NOW - 5 * MINUTE });
    expect(isDue(fresh, NOW)).toBe(false);
    const aged = automation({ createdAt: NOW - 10 * MINUTE });
    expect(isDue(aged, NOW)).toBe(true);
  });
});

describe('summarizeRuns7d', () => {
  it('splits successes and failures inside the window', () => {
    const runs = [
      run({ id: 'r1', ok: true, at: NOW - 1 * MINUTE }),
      run({ id: 'r2', ok: false, at: NOW - 2 * MINUTE }),
      run({ id: 'r3', ok: true, at: NOW - 3 * MINUTE }),
    ];
    expect(summarizeRuns7d(runs, NOW)).toEqual({ successful: 2, failed: 1 });
  });

  it('ignores runs older than 7 days', () => {
    const eightDays = 8 * 24 * 60 * MINUTE;
    const runs = [run({ id: 'old', ok: true, at: NOW - eightDays })];
    expect(summarizeRuns7d(runs, NOW)).toEqual({ successful: 0, failed: 0 });
  });
});

describe('createAutomation', () => {
  it('trims inputs and starts enabled without runs', () => {
    const a = createAutomation(
      { name: '  Chequeo  ', prompt: '  hacé algo  ', intervalMinutes: 60 },
      NOW,
    );
    expect(a.name).toBe('Chequeo');
    expect(a.prompt).toBe('hacé algo');
    expect(a.enabled).toBe(true);
    expect(a.lastRunAt).toBeNull();
    expect(a.createdAt).toBe(NOW);
  });

  it('clamps the interval to the minimum', () => {
    const a = createAutomation({ name: 'x', prompt: 'y', intervalMinutes: 1 }, NOW);
    expect(a.intervalMinutes).toBe(MIN_INTERVAL_MINUTES);
  });
});

describe('appendRun', () => {
  it('prepends the newest run', () => {
    const result = appendRun([run({ id: 'older' })], run({ id: 'newer' }));
    expect(result.map(r => r.id)).toEqual(['newer', 'older']);
  });

  it('caps the history length', () => {
    const full = Array.from({ length: MAX_RUN_HISTORY }, (_, i) => run({ id: `r${i}` }));
    const result = appendRun(full, run({ id: 'extra' }));
    expect(result).toHaveLength(MAX_RUN_HISTORY);
    expect(result[0]?.id).toBe('extra');
  });
});
