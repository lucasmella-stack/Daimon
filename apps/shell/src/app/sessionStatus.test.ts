import { describe, expect, it } from 'vitest';
import type { AgentRunSummary, AgentSessionSummary } from '@daimon/core';

import { sessionRunStates, sessionsAsking } from './sessionStatus';

function run(sessionId: string, status: AgentRunSummary['status'], updatedAt: number): AgentRunSummary {
  return { id: `${sessionId}-${updatedAt}`, sessionId, objective: '', surface: 'editor', workspace: '', mode: 'copilot', status, createdAt: 0, updatedAt, tasks: [] };
}

describe('sessionRunStates', () => {
  it('manda la última corrida de cada sesión', () => {
    const states = sessionRunStates([
      run('a', 'failed', 1),
      run('a', 'waiting_approval', 5),
      run('b', 'running', 2),
      run('c', 'completed', 9),
      run('c', 'failed', 3),
      run('d', 'paused', 1),
    ]);
    expect(states).toEqual({ a: 'approval', b: 'working', d: 'paused' });
  });

  it('sin corridas no hay estado', () => {
    expect(sessionRunStates([])).toEqual({});
  });
});

describe('sessionsAsking', () => {
  it('las que esperan un permiso, menos la del frente y las archivadas', () => {
    const session = (id: string, archived = false) => ({ id, title: id, archived }) as AgentSessionSummary;
    const sessions = [session('frente'), session('otra'), session('vieja', true), session('trabaja'), session('ya')];
    const runs = [
      ...['frente', 'otra', 'vieja'].map((id) => run(id, 'waiting_approval', 1)),
      run('trabaja', 'running', 1),
      run('ya', 'waiting_approval', 1),
      run('ya', 'completed', 2),
    ];
    expect(sessionsAsking(sessions, runs, 'frente').map(({ id }) => id)).toEqual(['otra']);
  });
});
