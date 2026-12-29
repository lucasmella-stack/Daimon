// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AgentRunSummary } from '@daimon/core';

import { ArgosLine } from './OpenInWindow';
import { SummaryPane, type SummaryPaneProps } from './SummaryPane';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const base: SummaryPaneProps = {
  workspaceLabel: 'daimon',
  branch: 'main',
  remoteHost: '',
  onOpenRemote: () => {},
  hasRun: true,
  context: { used: 4300, window: 16384 },
  connected: 3,
  onOpenConnections: () => {},
  artifacts: [{ id: 'a1', kind: 'agent-output', name: 'Investigar el ruteo', metadata: {} }],
  diff: { files: 2, additions: 484, deletions: 22 },
  diffState: { error: null, archived: false },
  runFinished: false,
  onOpenDiff: () => {},
  runs: {
    running: [{ id: 'r1', objective: 'Arreglar el ruteo', createdAt: 1_000, status: 'running' } as AgentRunSummary],
    finished: 15,
  },
  now: 14_000,
};

const empty: SummaryPaneProps = {
  ...base,
  branch: null,
  hasRun: false,
  context: null,
  connected: 0,
  artifacts: [],
  diff: { files: 0, additions: 0, deletions: 0 },
  runs: { running: [], finished: 0 },
};

describe('SummaryPane', () => {
  it('dice cuántos conectores de Claude hay prendidos y lleva a prenderlos', () => {
    const onOpenConnectors = vi.fn();
    const { rerender } = render(<SummaryPane {...base} connectors={{ on: 0, total: 3 }} onOpenConnectors={onOpenConnectors} />);
    fireEvent.click(screen.getByRole('button', { name: '0 de 3 conectores' }));
    expect(onOpenConnectors).toHaveBeenCalledTimes(1);
    rerender(<SummaryPane {...base} connectors={null} />);
    expect(screen.queryByText(/conectores/)).toBeNull();
  });

  it('muestra las seis secciones, en orden', () => {
    render(<SummaryPane {...base} />);
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual([
      'Entorno',
      'Contexto',
      // Cuenta proveedores de modelos y abre «Modelos»: «Conectores» se confundía con los
      // servicios (MCP) que se conectan a los bots.
      'Modelos',
      'Resultados',
      'Cambios',
      'Tareas en segundo plano',
    ]);
  });

  it('en el modo Argos, lo que se abre en una ventana tiene su botón', () => {
    const opened: string[] = [];
    render(
      <ArgosLine.Provider value="#2fbf8f">
        <SummaryPane
          {...base}
          artifacts={[{ id: 'd', kind: 'code-diff', name: 'El diff', metadata: {} }]}
          onOpenFolder={() => opened.push('carpeta')}
          onOpenGit={() => opened.push('git')}
          onOpenDiff={() => opened.push('cambios')}
        />
      </ArgosLine.Provider>,
    );
    for (const name of ['la carpeta', 'Git', 'El diff', 'los cambios']) fireEvent.click(screen.getByRole('button', { name: `Abrir ${name} en una ventana` }));
    expect(opened).toEqual(['carpeta', 'git', 'cambios', 'cambios']);
  });

  it('ninguna sección es una tarjeta', () => {
    const { container } = render(<SummaryPane {...base} />);
    const meter = container.querySelector('[role=meter]');
    const rounded = [...container.querySelectorAll('*')].filter(
      (el) => !meter?.contains(el) && [...el.classList].some((c) => c.startsWith('rounded')),
    );
    expect(rounded).toEqual([]);
  });

  it('con ventana conocida muestra el porcentaje y la barrita', () => {
    render(<SummaryPane {...base} />);
    expect(screen.getByText(/26 %/)).toBeTruthy();
    expect(screen.getByRole('meter').getAttribute('aria-valuenow')).toBe('26');
  });

  it('sin ventana no hay barrita', () => {
    render(<SummaryPane {...base} context={{ used: 4300, window: null }} />);
    expect(screen.queryByRole('meter')).toBeNull();
    expect(screen.getByText('4.300 tokens')).toBeTruthy();
  });

  it('sin rama no hay fila de rama', () => {
    render(<SummaryPane {...base} branch={null} />);
    expect(screen.queryByText('main')).toBeNull();
  });

  it('vacío muestra sólo lo que tiene algo que contar', () => {
    render(<SummaryPane {...empty} />);
    expect(screen.getAllByRole('region').map((section) => section.getAttribute('aria-label'))).toEqual([
      'Entorno',
      'Modelos',
    ]);
    // Cuenta proveedores: «Ninguno conectado» se leía mal con el modelo de la PC contestando al lado.
    expect(screen.getByText('Sin nube conectada')).toBeTruthy();
  });

  it('Cambios, Modelos y la conexión remota llevan a su lugar', () => {
    const onOpenDiff = vi.fn();
    const onOpenConnections = vi.fn();
    const onOpenRemote = vi.fn();
    render(
      <SummaryPane {...base} onOpenDiff={onOpenDiff} onOpenConnections={onOpenConnections} onOpenRemote={onOpenRemote} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /2 archivos/ }));
    fireEvent.click(screen.getByRole('button', { name: /3 conectados/ }));
    fireEvent.click(screen.getByRole('button', { name: /Sólo esta computadora/ }));
    expect(onOpenDiff).toHaveBeenCalledOnce();
    expect(onOpenConnections).toHaveBeenCalledOnce();
    expect(onOpenRemote).toHaveBeenCalledOnce();
  });

  it('si el diff no se pudo leer no dice "Sin cambios"', () => {
    render(
      <SummaryPane
        {...empty}
        hasRun
        diffState={{ error: 'No se pudo leer el diff del worktree.', archived: false }}
      />,
    );
    expect(screen.queryByText('Sin cambios')).toBeNull();
    expect(screen.getByText('No se pudo leer el diff')).toBeTruthy();
  });

  it('mientras carga el diff la sección Cambios no aparece', () => {
    render(<SummaryPane {...empty} hasRun diffState={{ error: null, archived: false }} />);
    expect(screen.queryByRole('region', { name: 'Cambios' })).toBeNull();
  });

  it('con el diff guardado lo muestra y avisa que es guardado', () => {
    render(
      <SummaryPane
        {...base}
        diff={{ files: 1, additions: 2, deletions: 1 }}
        diffState={{ error: null, archived: true }}
        runFinished
      />,
    );
    expect(screen.getByText(/1 archivo/)).toBeTruthy();
    expect(screen.getByText(/guardado/)).toBeTruthy();
  });

  it('corrida cerrada sin diff guardado', () => {
    render(
      <SummaryPane
        {...empty}
        hasRun
        runFinished
        diffState={{ error: 'El workspace no existe', archived: false }}
      />,
    );
    expect(screen.getByText('El diff ya no está')).toBeTruthy();
    expect(screen.queryByText('No se pudo leer el diff')).toBeNull();
  });

  it('las corridas en curso dicen cuánto llevan', () => {
    render(<SummaryPane {...base} />);
    expect(screen.getByText('Arreglar el ruteo')).toBeTruthy();
    expect(screen.getByText('13 s')).toBeTruthy();
    expect(screen.getByText('15 finalizadas')).toBeTruthy();
  });

  it('arrastrar Tareas sobre Entorno la deja primera, y el orden queda guardado', () => {
    render(<SummaryPane {...base} />);
    const handle = screen.getByRole('button', { name: 'Mover Tareas en segundo plano' });
    const target = screen.getByRole('region', { name: 'Entorno' });
    // jsdom no calcula posiciones: el bloque bajo el puntero se simula.
    const original = document.elementFromPoint;
    document.elementFromPoint = () => target;
    try {
      fireEvent.pointerDown(handle, { pointerId: 1, clientX: 10, clientY: 300 });
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 10, clientY: 20 });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 10, clientY: 20 });
    } finally {
      document.elementFromPoint = original;
    }

    const order = () => screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'));
    expect(order()[0]).toBe('Tareas en segundo plano');
    expect(JSON.parse(localStorage.getItem('daimon.summary.order') ?? '[]')[0]).toBe('tareas');

    cleanup();
    render(<SummaryPane {...base} />);
    expect(order()[0]).toBe('Tareas en segundo plano');
  });

  it('varias flechas seguidas mueven varios lugares, sin perder el foco', () => {
    render(<SummaryPane {...base} />);
    const grip = () => screen.getByRole('button', { name: 'Mover Cambios' });
    grip().focus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(grip());
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    const order = screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'));
    expect(order.indexOf('Cambios')).toBe(2);
  });

  it('con el teclado también se mueve', () => {
    render(<SummaryPane {...base} />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Mover Contexto' }), { key: 'ArrowUp' });
    expect(screen.getAllByRole('region')[0]!.getAttribute('aria-label')).toBe('Contexto');
  });
});

describe('SummaryPane · un arrastre que no termina bien', () => {
  it('si el puntero se cancela, el arrastre termina sin mover nada', () => {
    render(<SummaryPane {...base} />);
    const before = screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'));
    // Con un bloque bajo el puntero: si la cancelación no cortara el arrastre, el
    // pointerup siguiente (un clic cualquiera) movería Tareas a Entorno.
    const original = document.elementFromPoint;
    document.elementFromPoint = () => screen.getByRole('region', { name: 'Entorno' });
    try {
      fireEvent.pointerDown(screen.getByRole('button', { name: 'Mover Tareas en segundo plano' }), { button: 0 });
      fireEvent.pointerCancel(window);
      fireEvent.pointerUp(window);
    } finally {
      document.elementFromPoint = original;
    }
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(before);
  });

  it('al desmontarse a mitad del arrastre no deja escuchas colgadas', () => {
    const spy = vi.spyOn(window, 'removeEventListener');
    try {
      const { unmount } = render(<SummaryPane {...base} />);
      fireEvent.pointerDown(screen.getByRole('button', { name: 'Mover Tareas en segundo plano' }), { button: 0 });
      unmount();
      const removed = spy.mock.calls.map(([type]) => type);
      expect(removed).toEqual(expect.arrayContaining(['pointermove', 'pointerup', 'pointercancel']));
    } finally {
      spy.mockRestore();
    }
  });
});
