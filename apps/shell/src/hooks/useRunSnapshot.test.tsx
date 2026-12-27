// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunSummary } from '@daimon/core';

import { fetchJson } from '../app/http.js';
import { useRunSnapshot } from './useRunSnapshot';

vi.mock('../app/http.js', () => ({ fetchJson: vi.fn(), hostHeaders: () => ({}) }));

const run = (status: AgentRunSummary['status']): AgentRunSummary => ({
  id: 'run_r',
  sessionId: 'ses_r',
  objective: 'Derecha',
  surface: 'editor',
  workspace: '',
  mode: 'team',
  status,
  createdAt: 0,
  updatedAt: 0,
  tasks: [],
});

const detail = {
  id: 'run_r',
  approvals: [],
  artifacts: [{ id: 'a1', kind: 'agent-output', name: 'Investigar', checksum: 'x', metadata: { context_used: 900 } }],
  tasks: [{ id: 't1', title: 'Investigar', agent_id: 'native-researcher', status: 'completed', result: { output: 'listo', model: 'gemma' } }],
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.mocked(fetchJson).mockReset();
  vi.mocked(fetchJson).mockResolvedValue(detail);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useRunSnapshot', () => {
  it('trae la foto de la corrida', async () => {
    const { result } = renderHook(() => useRunSnapshot(run('running')));
    await waitFor(() => expect(result.current.tasks).toHaveLength(1));
    expect(result.current.tasks[0]).toMatchObject({ title: 'Investigar', output: 'listo', model: 'gemma' });
    expect(result.current.artifacts[0]).toMatchObject({ id: 'a1', metadata: { context_used: 900 } });
  });

  it('con la corrida terminada la pide una sola vez', async () => {
    renderHook(() => useRunSnapshot(run('completed')));
    await waitFor(() => expect(fetchJson).toHaveBeenCalledTimes(1));
    await act(async () => {
      vi.advanceTimersByTime(6000);
    });
    expect(fetchJson).toHaveBeenCalledTimes(1);
  });

  it('si la única pedida de una corrida terminada falla, la reintenta hasta tenerla', async () => {
    vi.mocked(fetchJson).mockRejectedValueOnce(new Error('host ocupado'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = renderHook(() => useRunSnapshot(run('completed')));
    await waitFor(() => expect(fetchJson).toHaveBeenCalledTimes(1));
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    await waitFor(() => expect(result.current.tasks).toHaveLength(1));
    // Con la foto en mano, deja de pedir.
    await act(async () => {
      vi.advanceTimersByTime(6000);
    });
    expect(fetchJson).toHaveBeenCalledTimes(2);
  });

  it('sin corrida devuelve el vacío y no pide nada', () => {
    const { result } = renderHook(() => useRunSnapshot(null));
    expect(result.current.tasks).toEqual([]);
    expect(fetchJson).not.toHaveBeenCalled();
  });
});
