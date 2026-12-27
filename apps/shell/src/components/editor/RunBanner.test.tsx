// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AgentRunSummary } from '@daimon/core';

import { RunTasksPane, useRunTasks } from './RunBanner';
import { bannerFor, formatElapsed } from '../../app/runBanner';

/** Las dos piezas juntas, como las monta quien las usa: el recuadro arriba, el badge en la fila de abajo. */
function RunBanner({ run }: { run: AgentRunSummary | null }) {
  const { badge, box } = useRunTasks(run);
  return (
    <>
      {box}
      {badge}
    </>
  );
}

afterEach(cleanup);

const task = (title: string, status: string) =>
  ({ id: title, runId: 'r', title, agentId: 'a', status, dependsOn: [] }) as unknown as AgentRunSummary['tasks'][number];
const run = (status: AgentRunSummary['status'], tasks = [task('Investigar', 'completed'), task('Implementar y probar', 'running'), task('Revisar', 'pending')]) =>
  ({ id: 'r1', sessionId: 's', objective: '', surface: '', workspace: '', mode: 'team', status, createdAt: 0, updatedAt: 200_000, tasks }) as AgentRunSummary;

describe('RunBanner', () => {
  // 18/11: el nombre del paso ya está en la conversación; acá va lo que en Claude dice la ruedita.
  it('mientras trabaja dice por qué tarea va y cuánto lleva, sin repetir su nombre', () => {
    expect(bannerFor(run('running'), 75_000).text).toBe('Trabajando · tarea 2 de 3 · 1:15');
  });

  it('al terminar dice cómo terminó, con el tiempo total', () => {
    expect(bannerFor(run('completed'), 999_999).text).toBe('Terminó · 3 tareas · 3:20');
    expect(bannerFor(run('failed'), 0).text).toBe('Falló en «Implementar y probar» · 3:20');
    expect(bannerFor(run('waiting_approval'), 60_000).text).toBe('Espera tu aprobación · 1:00');
  });

  it('sin corrida no hay nada; con una, un badge chiquito que dice cómo va', () => {
    const { container, rerender } = render(<RunBanner run={null} />);
    expect(container.textContent).toBe('');
    rerender(<RunBanner run={run('completed')} />);
    expect(screen.getByRole('status').textContent).toBe('Terminó · 3 tareas · 3:20');
    expect(container.querySelector('[data-run-banner]')).toBeNull();
  });

  // El recuadro entero era la zona que se anuncia y adentro corría el reloj: un lector de pantalla
  // leía «Trabajando · tarea 2 de 3 · 1:15» una vez por segundo (revisión del 21/11).
  it('mientras trabaja, el reloj se ve en el recuadro pero no está en lo que se anuncia', () => {
    const { container } = render(<RunBanner run={run('running')} />);
    expect(screen.getByRole('status').textContent).toBe('Trabajando · tarea 2 de 3');
    fireEvent.click(screen.getByRole('button', { name: 'Ver las tareas' }));
    expect(screen.getByRole('status').textContent).toBe('Trabajando · tarea 2 de 3');
    expect(container.querySelector('[data-elapsed]')?.textContent).toMatch(/^ · \d+:\d\d$/);
    expect(container.querySelector('[aria-live]')).toBeNull();
  });

  it('formatea minutos y segundos', () => {
    expect(formatElapsed(65_400)).toBe('1:05');
    expect(formatElapsed(-5)).toBe('0:00');
  });
});

describe('RunBanner · el badge y las tareas', () => {
  // «que se vea como un badge chiquito con el circulito cambiando de color y el
  // número 1/2 cambiando; cuando uno lo cierre se meta ahí, y lo pueda abrir arriba del input».
  const badge = (container: HTMLElement) => container.querySelector('[data-run-badge]');
  const tone = (container: HTMLElement) => badge(container)?.querySelector('[data-tone]')?.getAttribute('data-tone');
  const count = (container: HTMLElement) => badge(container)?.querySelector('[data-count]')?.textContent;

  it('arranca como badge: el ícono de cómo va y por qué tarea va, sin listar nada', () => {
    const { container } = render(<RunBanner run={run('running')} />);
    expect(badge(container)).toBeTruthy();
    // El ícono es el mismo del recuadro (el tilde verde al terminar), no un punto de color.
    expect(badge(container)?.querySelector('[data-tone] svg')).toBeTruthy();
    expect([tone(container), count(container)]).toEqual(['live', '2/3']);
    expect(screen.queryByRole('list', { name: 'Tareas de la corrida' })).toBeNull();
  });

  it('una corrida que todavía no tiene tareas muestra el ícono solo, y abierta no lista nada', () => {
    const { container } = render(<RunBanner run={run('queued', [])} />);
    expect(badge(container)?.querySelector('[data-tone] svg')).toBeTruthy();
    expect(count(container)).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Ver las tareas' }));
    expect(screen.getByRole('status').textContent).toBe('En cola');
    expect(screen.queryByRole('list', { name: 'Tareas de la corrida' })).toBeNull();
  });

  it('el número y el color cambian con la corrida', () => {
    const { container, rerender } = render(<RunBanner run={run('running', [task('A', 'running'), task('B', 'pending')])} />);
    expect([tone(container), count(container)]).toEqual(['live', '1/2']);
    rerender(<RunBanner run={run('running', [task('A', 'completed'), task('B', 'running')])} />);
    expect([tone(container), count(container)]).toEqual(['live', '2/2']);
    rerender(<RunBanner run={run('waiting_approval', [task('A', 'completed'), task('B', 'running')])} />);
    expect(tone(container)).toBe('warn');
    rerender(<RunBanner run={run('completed', [task('A', 'completed'), task('B', 'completed')])} />);
    expect([tone(container), count(container)]).toEqual(['ok', '2/2']);
    rerender(<RunBanner run={run('failed', [task('A', 'completed'), task('B', 'failed')])} />);
    expect(tone(container)).toBe('error');
  });

  it('tocarlo abre el recuadro con las tareas, y cerrarlo lo devuelve al badge en vez de sacarlo', () => {
    const { container } = render(<RunBanner run={run('running')} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ver las tareas' }));
    const tasks = screen.getByRole('list', { name: 'Tareas de la corrida' });
    expect(tasks.textContent).toContain('Investigar');
    expect(tasks.textContent).toContain('Revisar');
    expect(badge(container)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Ocultar las tareas' }));
    expect(screen.queryByRole('list', { name: 'Tareas de la corrida' })).toBeNull();
    expect(badge(container)).toBeTruthy();
  });

  it('terminada sigue ahí, como badge, y se puede volver a abrir', () => {
    const { container } = render(<RunBanner run={run('completed')} />);
    expect(badge(container)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ver las tareas' }));
    expect(screen.getByRole('list', { name: 'Tareas de la corrida' }).textContent).toContain('Revisar');
  });

  it('una corrida nueva arranca como badge aunque la anterior hubiera quedado abierta', () => {
    const { container, rerender } = render(<RunBanner run={run('running')} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ver las tareas' }));
    rerender(<RunBanner run={{ ...run('running'), id: 'r2' }} />);
    expect(badge(container)).toBeTruthy();
  });
});

describe('RunBanner · el orden de las tareas', () => {
  it('las hechas arriba, después la que anda y al final las que faltan', () => {
    render(
      <RunBanner
        run={run('running', [task('Implementar', 'pending'), task('Revisar', 'pending'), task('Diseñar', 'completed'), task('Investigar', 'running')])}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Ver las tareas' }));
    const pasos = screen.getAllByRole('listitem').map((item) => item.textContent);
    expect(pasos).toEqual(['Diseñar', 'Investigar', 'Implementar', 'Revisar']);
  });
});

// 15/12: «al cuadro le ponés un botón de expandir al lado del de minimizar y que se abra
// como la foto de Claude al lado del chat».
describe('Las tareas al costado', () => {
  function Box({ onExpand }: { onExpand?: () => void }) {
    const { badge, box } = useRunTasks(run('running'), { onExpand });
    return (
      <>
        {box}
        {badge}
      </>
    );
  }

  it('el recuadro trae el botón de expandir al lado del de minimizar, y lo avisa', () => {
    const calls: number[] = [];
    render(<Box onExpand={() => calls.push(1)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ver las tareas' }));
    const expand = screen.getByRole('button', { name: 'Abrir las tareas al costado' });
    const hide = screen.getByRole('button', { name: 'Ocultar las tareas' });
    expect(expand.nextElementSibling).toBe(hide);
    fireEvent.click(expand);
    expect(calls).toEqual([1]);
  });

  it('sin dónde abrirlas, no hay botón de expandir', () => {
    render(<Box />);
    fireEvent.click(screen.getByRole('button', { name: 'Ver las tareas' }));
    expect(screen.queryByRole('button', { name: 'Abrir las tareas al costado' })).toBeNull();
  });

  it('la columna separa lo que corre de lo terminado, y lo terminado se pliega', () => {
    const closed: number[] = [];
    render(<RunTasksPane run={run('running')} onClose={() => closed.push(1)} />);
    const running = screen.getByRole('list', { name: 'En ejecución' });
    expect([...running.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['Implementar y probar', 'Revisar']);
    expect(screen.getByRole('list', { name: 'Finalizado' }).textContent).toContain('Investigar');
    fireEvent.click(screen.getByRole('button', { name: /Finalizado 1/ }));
    expect(screen.queryByRole('list', { name: 'Finalizado' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar las tareas' }));
    expect(closed).toEqual([1]);
  });

  it('sin corrida, la columna lo dice en vez de quedar vacía', () => {
    render(<RunTasksPane run={null} onClose={() => {}} />);
    expect(screen.getByText('No hay tareas en esta charla.')).toBeTruthy();
  });
});
