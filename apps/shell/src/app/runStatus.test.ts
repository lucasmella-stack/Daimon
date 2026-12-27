import { describe, expect, it } from 'vitest';

import { isFinished, isTaskClosed } from './runStatus';

describe('runStatus', () => {
  it('una corrida terminó si completó, falló o la cancelaron', () => {
    for (const status of ['completed', 'failed', 'cancelled']) expect(isFinished(status)).toBe(true);
    for (const status of ['queued', 'running', 'paused', 'waiting_approval', 'skipped', 'otro']) expect(isFinished(status)).toBe(false);
  });

  it('una tarea salteada también está cerrada', () => {
    for (const status of ['completed', 'failed', 'cancelled', 'skipped']) expect(isTaskClosed(status)).toBe(true);
    for (const status of ['pending', 'blocked', 'running', 'waiting_approval']) expect(isTaskClosed(status)).toBe(false);
  });
});
