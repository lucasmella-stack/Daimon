import { describe, expect, it } from 'vitest';
import type { AgentRunSummary } from '@daimon/core';

import type { DiffFile } from './diff';
import type { ProviderConnection } from './providerConnectionsApi';
import type { RunArtifact } from '../hooks/useAgentKernel';
import {
  connectedCount,
  contextUsage,
  diffTotals,
  formatContext,
  liveContextUsage,
  lastCodeDiffId,
  remoteLabel,
  sessionRuns,
} from './runSummary';

const output = (id: string, metadata: Record<string, unknown>): RunArtifact => ({
  id,
  kind: 'agent-output',
  name: id,
  metadata,
});

describe('contextUsage', () => {
  it('sin artefactos no hay dato', () => {
    expect(contextUsage([])).toBeNull();
  });

  it('toma el último artefacto de salida, no la suma', () => {
    const artifacts = [
      output('a', { context_used: 1000, context_window: 16384 }),
      output('b', { context_used: 4300, context_window: 16384 }),
    ];
    expect(contextUsage(artifacts)).toEqual({ used: 4300, window: 16384 });
  });

  it('un diff con números no cuenta', () => {
    const diff: RunArtifact = { id: 'd', kind: 'code-diff', name: 'diff', metadata: { context_used: 9000 } };
    expect(contextUsage([output('a', { context_used: 1000, context_window: null }), diff])).toEqual({
      used: 1000,
      window: null,
    });
  });

  it('si la última tarea no informó contexto (un CLI), no se muestra el de una anterior', () => {
    const artifacts = [
      output('nativa', { context_used: 4300, context_window: 16384 }),
      output('cli', { model: 'claude' }),
    ];
    expect(contextUsage(artifacts)).toBeNull();
  });

  it('cero tokens no es un dato', () => {
    expect(contextUsage([output('a', { context_used: 0, context_window: 16384 })])).toBeNull();
  });
});

describe('liveContextUsage: el uso de la ventana con la tarea andando', () => {
  it('toma lo que avisó la tarea en marcha', () => {
    const tasks = [
      { status: 'completed', progress: null },
      { status: 'running', progress: { context: { used: 11187, window: 32768 } } },
    ];
    expect(liveContextUsage(tasks)).toEqual({ used: 11187, window: 32768 });
  });

  it('sin ventana conocida no la inventa', () => {
    expect(liveContextUsage([{ status: 'running', progress: { context: { used: 900, window: 0 } } }])).toEqual({
      used: 900,
      window: null,
    });
  });

  it('una tarea que todavía no avisó, o que ya terminó, no da dato', () => {
    expect(liveContextUsage([{ status: 'running', progress: {} }])).toBeNull();
    expect(liveContextUsage([{ status: 'completed', progress: { context: { used: 5, window: 10 } } }])).toBeNull();
  });
});

describe('formatContext', () => {
  it('con una tarea andando que todavía no avisó, se está midiendo', () => {
    expect(formatContext(null, true, true)).toEqual({ text: 'midiendo…', percent: null });
  });

  it('sin corridas', () => {
    expect(formatContext(null, false)).toEqual({ text: 'sin corridas', percent: null });
  });

  it('corrida sin dato', () => {
    expect(formatContext(null, true)).toEqual({ text: 'sin dato', percent: null });
  });

  it('con ventana: tokens, ventana y porcentaje', () => {
    const shown = formatContext({ used: 4300, window: 16384 }, true);
    expect(shown.text).toContain('4.300');
    expect(shown.text).toContain('16.384');
    expect(shown.text).toContain('26 %');
    expect(shown.percent).toBe(26);
  });

  it('sin ventana no inventa un porcentaje', () => {
    expect(formatContext({ used: 4300, window: null }, true)).toEqual({ text: '4.300 tokens', percent: null });
  });
});

describe('diffTotals', () => {
  it('suma archivos, líneas agregadas y borradas', () => {
    const files = [
      { path: 'a', status: 'modified', additions: 3, deletions: 1, lines: [] },
      { path: 'b', status: 'added', additions: 2, deletions: 0, lines: [] },
    ] as DiffFile[];
    expect(diffTotals(files)).toEqual({ files: 2, additions: 5, deletions: 1 });
  });
});

describe('sessionRuns', () => {
  const run = (id: string, sessionId: string, status: AgentRunSummary['status'], createdAt: number) =>
    ({ id, sessionId, status, createdAt, updatedAt: createdAt, objective: id, surface: 'editor', workspace: '', mode: 'team', tasks: [] }) as AgentRunSummary;

  it('separa las que corren de las terminadas, sólo de la sesión pedida', () => {
    const runs = [
      run('r1', 's1', 'running', 3),
      run('r2', 's1', 'completed', 2),
      run('r3', 's1', 'failed', 1),
      run('r4', 's2', 'running', 4),
    ];
    const result = sessionRuns(runs, 's1');
    expect(result.running.map((r) => r.id)).toEqual(['r1']);
    expect(result.finished).toBe(2);
  });

  it('sin sesión no hay corridas', () => {
    expect(sessionRuns([run('r1', 's1', 'running', 1)], null)).toEqual({ running: [], finished: 0 });
  });
});

describe('connectedCount', () => {
  it('cuenta sólo las que tienen clave', () => {
    const conn = (api_key_configured: boolean) => ({ api_key_configured }) as ProviderConnection;
    expect(connectedCount([])).toBe(0);
    expect(connectedCount([conn(true), conn(false)])).toBe(1);
  });
});

describe('remoteLabel', () => {
  it('sin host es esta computadora', () => {
    expect(remoteLabel('')).toBe('Sólo esta computadora');
    expect(remoteLabel('100.64.0.2:8180')).toBe('100.64.0.2:8180');
  });
});

describe('lastCodeDiffId', () => {
  it('el último diff guardado de la corrida', () => {
    const diff = (id: string): RunArtifact => ({ id, kind: 'code-diff', name: id, metadata: {} });
    expect(lastCodeDiffId([diff('d1'), output('o1', {}), diff('d2'), output('o2', {})])).toBe('d2');
    expect(lastCodeDiffId([output('o1', {})])).toBeNull();
  });
});
