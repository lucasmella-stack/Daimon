import { describe, expect, it } from 'vitest';
import type { AgentRunSummary } from '@daimon/core';

import { runSuggestions } from './runSuggestions';

const run = (status: AgentRunSummary['status'], objective = 'Agregá to_upper'): AgentRunSummary => ({
  id: 'run_1',
  sessionId: 'ses_1',
  objective,
  surface: 'editor',
  workspace: '',
  mode: 'team',
  status,
  createdAt: 0,
  updatedAt: 0,
  tasks: [],
});
const diff = { kind: 'code-diff' };
const receipt = { kind: 'integration-receipt' };
const labels = (list: ReturnType<typeof runSuggestions>) => list.map((s) => s.label);

describe('runSuggestions', () => {
  it('sin corrida no sugiere nada', () => {
    expect(runSuggestions(null, [])).toEqual([]);
  });

  it('mientras trabaja no sugiere nada: se frena con el cuadrado, como en Claude, y Tab no la corta', () => {
    for (const status of ['running', 'queued', 'paused'] as const) {
      expect(runSuggestions(run(status), [])).toEqual([]);
    }
  });

  it('esperando un permiso no sugiere: se contesta en el pedido de permiso', () => {
    expect(runSuggestions(run('waiting_approval'), [])).toEqual([]);
  });

  it('terminada con cambios sin revisar: primero revisarlos (el host no integra un diff que nadie vio)', () => {
    const [first] = runSuggestions(run('completed'), [diff]);
    expect(first).toEqual({ id: 'review', label: 'Revisar los cambios', action: { kind: 'pane', pane: 'diff' } });
  });

  it('con los cambios revisados: integrarlos', () => {
    const [first] = runSuggestions(run('completed'), [diff], { reviewed: true });
    expect(first).toEqual({ id: 'finish', label: 'Integrar los cambios', action: { kind: 'command', command: { name: 'finish', argument: '' } } });
  });

  it('con los cambios ya integrados, o sin cambios, no hay nada que hacer', () => {
    expect(runSuggestions(run('completed'), [diff, receipt], { reviewed: true })).toEqual([]);
    expect(runSuggestions(run('completed'), [])).toEqual([]);
  });

  it('si falló o se canceló, reintentar con el mismo pedido (cada pedido es una sesión nueva)', () => {
    expect(runSuggestions(run('failed'), [])).toEqual([
      { id: 'retry', label: 'Reintentá: Agregá to_upper', action: { kind: 'prompt' } },
    ]);
    expect(labels(runSuggestions(run('cancelled'), []))).toEqual(['Reintentá: Agregá to_upper']);
  });

  it('reintentar un reintento no encadena el prefijo', () => {
    expect(labels(runSuggestions(run('failed', 'Reintentá: Agregá to_upper'), []))).toEqual(['Reintentá: Agregá to_upper']);
  });
});
