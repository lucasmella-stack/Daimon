// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AgentRunSummary } from '@daimon/core';

import { RunView } from './RunView';

afterEach(cleanup);

function run(overrides: Partial<AgentRunSummary> = {}): AgentRunSummary {
  return {
    id: 'run-1',
    sessionId: 'session-1',
    objective: 'Corregí el parser y agregá pruebas',
    surface: 'editor',
    workspace: 'repos/daimon',
    mode: 'team',
    status: 'running',
    createdAt: 0,
    updatedAt: 0,
    tasks: [
      { id: 't1', runId: 'run-1', title: 'Diseñar la implementación', agentId: 'planner', status: 'completed', dependsOn: [], writeScopes: [], mandatory: true },
      { id: 't2', runId: 'run-1', title: 'Escribir el código', agentId: 'code', status: 'running', dependsOn: ['t1'], writeScopes: [], mandatory: true },
      { id: 't3', runId: 'run-1', title: 'Cerrar la ejecución', agentId: 'coordinator', status: 'blocked', dependsOn: ['t2'], writeScopes: [], mandatory: true },
    ],
    ...overrides,
  };
}

function renderView(overrides: Partial<React.ComponentProps<typeof RunView>> = {}) {
  const onCommand = vi.fn().mockResolvedValue('ok');
  render(
    <RunView
      run={run()}
      pendingApprovals={[]}
      artifacts={[]}
      onCommand={onCommand}
      {...overrides}
    />,
  );
  return { onCommand };
}

describe('RunView', () => {
  it('no repite el objetivo ni las tareas: eso ya está en la conversación', () => {
    renderView();
    expect(screen.queryByText('Corregí el parser y agregá pruebas')).toBeNull();
    expect(screen.queryByText('Escribir el código')).toBeNull();
  });

  it('una consulta (sólo lee el repo) no deja nada que mostrar', () => {
    const { container } = render(
      <RunView
        run={run({
          status: 'completed',
          tasks: [{ id: 't1', runId: 'run-1', title: 'Responder leyendo el repositorio', agentId: 'native-researcher', status: 'completed', dependsOn: [], writeScopes: [], mandatory: true }],
        })}
        pendingApprovals={[]}
        artifacts={[]}
        onCommand={vi.fn()}
      />,
    );
    expect(container.innerHTML).toBe('');
  });

  it('una consulta contestada por Claude Code tampoco deja nada que mostrar', () => {
    const { container } = render(
      <RunView
        run={run({
          status: 'completed',
          tasks: [{ id: 't1', runId: 'run-1', title: 'Responder leyendo el repositorio', agentId: 'claude-code-answer', status: 'completed', dependsOn: [], writeScopes: [], mandatory: true }],
        })}
        pendingApprovals={[]}
        artifacts={[]}
        onCommand={vi.fn()}
      />,
    );
    expect(container.innerHTML).toBe('');
  });

  it('sin aprobaciones pendientes no ofrece el botón Aprobar', () => {
    renderView();
    expect(screen.queryByRole('button', { name: /aprobar/i })).toBeNull();
  });

  it('con una aprobación pendiente muestra la justificación y aprueba esa acción exacta', async () => {
    const { onCommand } = renderView({
      run: run({ status: 'waiting_approval' }),
      pendingApprovals: [{ id: 'ap-9', actionType: 'run_tests', rationale: 'Correr pytest sobre el worktree', payload: {} }],
    });
    expect(screen.getByText(/Correr pytest sobre el worktree/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /aprobar/i }));
    expect(onCommand).toHaveBeenCalledWith({ name: 'approve', argument: 'ap-9' });
    expect(await screen.findByText('ok')).toBeTruthy();
  });

  it('primero se ven los cambios y recién ahí aparece Integrar; integrado, no queda nada para apretar', async () => {
    const { onCommand } = renderView({ run: run({ status: 'completed' }) });
    expect(screen.queryByRole('button', { name: /integrar/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /ver cambios/i }));
    await waitFor(() => expect(onCommand).toHaveBeenLastCalledWith({ name: 'diff', argument: '' }));
    fireEvent.click(await screen.findByRole('button', { name: /integrar/i }));
    await waitFor(() => expect(onCommand).toHaveBeenLastCalledWith({ name: 'finish', argument: '' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /integrar|ver cambios/i })).toBeNull());
  });

  // 17/11: «Ver cambios» mostraba el texto crudo de git (`## daimon/…`, ` M precios.py`) sin colores.
  it('los cambios se ven como diff, por archivo y con colores, sin el estado de git', async () => {
    const raw = [
      '## daimon/agreg-en-precios-20261117',
      ' M precios.py',
      'diff --git a/precios.py b/precios.py',
      'index 92bc207..bbd9614 100644',
      '--- a/precios.py',
      '+++ b/precios.py',
      '@@ -16,3 +16,4 @@ def total_con_iva(items):',
      ' def aplicar_descuento(total, porcentaje):',
      '-    return total',
      '+    return round(total, 2)',
      '+# fin',
    ].join('\n');
    const onCommand = vi.fn().mockResolvedValue(raw);
    renderView({ onCommand, run: run({ status: 'completed' }) });
    fireEvent.click(screen.getByRole('button', { name: /ver cambios/i }));
    const file = await screen.findByRole('region', { name: 'precios.py' });
    expect(file.textContent).toContain('+2');
    const lines = [...file.querySelectorAll('pre > div')];
    expect(lines.find((line) => line.textContent?.includes('round(total, 2)'))?.className).toContain('emerald');
    const removed = lines.find((line) => line.textContent?.includes('return total') && !line.textContent.includes('round'));
    expect(removed?.className).toContain('rose');
    expect(document.body.textContent).not.toContain('## daimon/');
  });

  it('mientras corre se pueden mirar los cambios pero no integrar, y cortar va por el input', () => {
    renderView();
    expect(screen.getByRole('button', { name: /ver cambios/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /integrar/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /cancelar/i })).toBeNull();
  });

  it('muestra el error del comando sin tragárselo', async () => {
    const onCommand = vi.fn().mockRejectedValue(new Error('No pude leer los cambios'));
    renderView({ onCommand, run: run({ status: 'completed' }) });
    fireEvent.click(screen.getByRole('button', { name: /ver cambios/i }));
    expect(await screen.findByText(/No pude leer los cambios/)).toBeTruthy();
  });

  it('el permiso para cambiar archivos se pide en castellano llano, sin el nombre técnico', () => {
    renderView({
      run: run({ status: 'waiting_approval' }),
      pendingApprovals: [
        { id: 'apr_1', actionType: 'workspace:write', rationale: "El agente native-coder necesita workspace:write para ejecutar la tarea 'Implementar y probar'.", payload: {} },
      ],
    });
    expect(screen.getByText('¿Dejás que cambie archivos?')).toBeTruthy();
    expect(screen.getByText(/copia aparte/)).toBeTruthy();
    expect(screen.queryByText(/workspace:write|native-coder/)).toBeNull();
  });

  it('Plan: muestra el plan entero y el botón dice qué se aprueba', () => {
    const { onCommand } = renderView({
      run: run({ status: 'waiting_approval' }),
      pendingApprovals: [
        { id: 'ap-plan', actionType: 'plan:approve', rationale: 'Revisá el plan', payload: { plan: '1. Editar app.py\n2. Correr pytest' } },
      ],
    });
    expect(screen.getByText('Plan del equipo')).toBeTruthy();
    expect(screen.getByText(/1\. Editar app\.py/).textContent).toContain('2. Correr pytest');
    fireEvent.click(screen.getByRole('button', { name: 'Aprobar plan' }));
    expect(onCommand).toHaveBeenCalledWith({ name: 'approve', argument: 'ap-plan' });
  });

  it('Manual: un paso de edición muestra qué sale y qué entra', () => {
    renderView({
      run: run({ status: 'waiting_approval' }),
      pendingApprovals: [
        {
          id: 'ap-step',
          actionType: 'step:file_edit',
          rationale: 'Editar app.py',
          payload: { tool: 'file_edit', args: { path: 'app.py', old: 'answer = 41', new: 'answer = 42' } },
        },
      ],
    });
    expect(screen.getByText('¿Dejás que edite este archivo?')).toBeTruthy();
    expect(screen.getByText('- answer = 41')).toBeTruthy();
    expect(screen.getByText('+ answer = 42')).toBeTruthy();
  });

  it('Manual: un comando muestra la línea exacta que va a correr', () => {
    renderView({
      pendingApprovals: [
        {
          id: 'ap-cmd',
          actionType: 'step:run_command',
          rationale: 'Ejecutar: pytest -q',
          payload: { tool: 'run_command', args: { command: 'pytest -q' } },
        },
      ],
    });
    expect(screen.getByText('¿Dejás que corra este comando?')).toBeTruthy();
    expect(screen.getByText('$ pytest -q')).toBeTruthy();
  });

  it('dice cuando la corrida usa otro agente que el pedido', () => {
    renderView({ notice: 'esta corrida usa el nativo en lugar de claude-code.' });
    expect(screen.getByText(/en lugar de claude-code/)).toBeTruthy();
  });
});
