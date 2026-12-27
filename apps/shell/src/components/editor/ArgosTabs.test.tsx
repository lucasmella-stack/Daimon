// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import type { AgentRunSummary, AgentSessionSummary } from '@daimon/core';

import { ARGOS_COLORS, enterArgos, placeTab, readArgos } from '../../app/argos';
import { ArgosTabs } from './ArgosTabs';
import { SESSION_DRAG_TYPE } from './sessionDrag';

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const session = (id: string, workspace: string, extra: Partial<AgentSessionSummary> = {}): AgentSessionSummary => ({
  id, title: `Sesión ${id}`, workspace, surface: 'editor', createdAt: 0, updatedAt: 0, ...extra,
});
const SESSIONS = [session('a', 'repos/tienda'), session('b', 'repos/mi-app'), session('c', 'repos/tienda')];
const RUNS = [{ id: 'r', sessionId: 'b', status: 'waiting_approval', updatedAt: 1 }] as AgentRunSummary[];

function Bar({ sessions = SESSIONS, start = 'a' as string | null, onSelect = (_: string) => {}, onRename = (_: string, __: string) => {} }) {
  const [active, setActive] = useState(start);
  return (
    <ArgosTabs
      sessions={sessions}
      activeId={active}
      busy={false}
      runs={RUNS}
      onRename={onRename}
      onSelect={(id) => {
        onSelect(id);
        setActive(id);
      }}
    />
  );
}
const names = () => screen.getAllByRole('tab').map((tab) => tab.getAttribute('aria-label'));
const selected = () => screen.getByRole('tab', { selected: true }).getAttribute('aria-label');

/** jsdom no tiene DragEvent con coordenadas ni dataTransfer: se le ponen a mano. */
function drag(type: 'dragEnter' | 'dragOver' | 'drop', target: Element, id: string, clientX = 0) {
  const event = createEvent[type](target);
  Object.defineProperty(event, 'clientX', { value: clientX });
  Object.defineProperty(event, 'dataTransfer', { value: { types: [SESSION_DRAG_TYPE], getData: () => id, dropEffect: 'none' } });
  fireEvent(target, event);
  return event;
}

describe('ArgosTabs', () => {
  it('una pestaña por sesión en curso, de distintos proyectos, con su proyecto y su estado', () => {
    enterArgos('a');
    placeTab('b');
    render(<Bar />);
    expect(names()).toEqual(['Sesión a, tienda', 'Sesión b, mi-app']);
    expect(selected()).toBe('Sesión a, tienda');
    expect(screen.getByLabelText('Espera tu aprobación')).toBeTruthy();
  });

  it('la sesión del frente siempre tiene pestaña, aunque se haya elegido en la lista', () => {
    enterArgos('b');
    render(<Bar start="c" />);
    expect(names()).toEqual(['Sesión b, mi-app', 'Sesión c, tienda']);
  });

  it('doble clic cambia el nombre: Enter lo guarda una sola vez y Escape lo deja', () => {
    enterArgos('a');
    const onRename = vi.fn();
    render(<Bar onRename={onRename} />);
    const rename = (key: string, value: string) => {
      fireEvent.doubleClick(screen.getByRole('tab'));
      const input = screen.getByRole('textbox', { name: 'Nuevo nombre de Sesión a' });
      expect(document.activeElement).toBe(input);
      fireEvent.change(input, { target: { value } });
      fireEvent.keyDown(input, { key });
      fireEvent.blur(input);
      expect(screen.queryByRole('textbox')).toBeNull();
    };
    rename('Escape', 'Otro');
    rename('Enter', '   ');
    expect(onRename).not.toHaveBeenCalled();
    rename('Enter', '  Precios ');
    expect(onRename.mock.calls).toEqual([['a', 'Precios']]);
  });

  it('con el botón derecho se le cambia el color, y queda guardado', () => {
    enterArgos('a');
    render(<Bar />);
    fireEvent.contextMenu(screen.getByRole('tab'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cambiar color' }));
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(ARGOS_COLORS.length);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Azul' }));
    expect(readArgos().tabs).toEqual([{ id: 'a', color: 4 }]);
  });

  it('el menú del botón derecho también cambia el nombre', () => {
    enterArgos('a');
    render(<Bar />);
    fireEvent.contextMenu(screen.getByRole('tab'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cambiar nombre' }));
    expect(screen.getByRole('textbox', { name: 'Nuevo nombre de Sesión a' })).toBeTruthy();
  });

  it('tocar otra la trae al frente', () => {
    enterArgos('a');
    placeTab('b');
    const onSelect = vi.fn();
    render(<Bar onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Sesión b, mi-app' }));
    expect(onSelect).toHaveBeenCalledWith('b');
    expect(selected()).toBe('Sesión b, mi-app');
  });

  it('cerrar la del frente pasa a la vecina y no vuelve a aparecer', () => {
    ['a', 'b', 'c'].forEach((id) => placeTab(id));
    render(<Bar start="b" />);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar la pestaña Sesión b' }));
    expect(names()).toEqual(['Sesión a, tienda', 'Sesión c, tienda']);
    expect(selected()).toBe('Sesión a, tienda');
  });

  it('cerrada la del frente, no vuelve aunque el cambio de sesión tarde en llegar', () => {
    ['a', 'b'].forEach((id) => placeTab(id));
    render(<ArgosTabs sessions={SESSIONS} activeId="b" busy={false} onRename={() => {}} onSelect={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar la pestaña Sesión b' }));
    expect(names()).toEqual(['Sesión a, tienda']);
  });

  it('cerrar otra no cambia la del frente; la única no se puede cerrar', () => {
    ['a', 'b'].forEach((id) => placeTab(id));
    const onSelect = vi.fn();
    render(<Bar onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar la pestaña Sesión b' }));
    expect(onSelect).not.toHaveBeenCalled();
    expect(names()).toEqual(['Sesión a, tienda']);
    expect(screen.queryByRole('button', { name: /Cerrar la pestaña/ })).toBeNull();
  });

  it('soltar una sesión de la lista la pone en ese lugar y la abre', () => {
    ['a', 'b'].forEach((id) => placeTab(id));
    render(<Bar />);
    const cells = [...document.querySelectorAll<HTMLElement>('[data-argos-tab]')];
    cells.forEach((cell, i) => {
      cell.getBoundingClientRect = () => ({ left: i * 100, right: i * 100 + 100, width: 100 }) as DOMRect;
    });
    const bar = screen.getByRole('tablist');
    expect(drag('dragOver', bar, 'c', 120).defaultPrevented).toBe(true);
    expect(document.querySelector('[data-argos-mark]')).toBeTruthy();
    drag('drop', bar, 'c', 120);
    expect(readArgos().tabs.map((tab) => tab.id)).toEqual(['a', 'c', 'b']);
    expect(selected()).toBe('Sesión c, tienda');
    expect(document.querySelector('[data-argos-mark]')).toBeNull();
  });

  it('acepta la sesión apenas entra: con un tirón rápido no llega a moverse adentro', () => {
    enterArgos('a');
    render(<Bar />);
    expect(drag('dragEnter', screen.getByRole('tablist'), 'c').defaultPrevented).toBe(true);
  });

  it('un id que no es de una sesión conocida no abre nada', () => {
    enterArgos('a');
    const onSelect = vi.fn();
    render(<Bar onSelect={onSelect} />);
    drag('drop', screen.getByRole('tablist'), 'ajena');
    expect(onSelect).not.toHaveBeenCalled();
    expect(readArgos().tabs).toHaveLength(1);
  });

  it('las archivadas no se ven y las borradas se olvidan', () => {
    ['a', 'b', 'x'].forEach((id) => placeTab(id));
    render(<Bar sessions={[SESSIONS[0]!, { ...SESSIONS[1]!, archived: true }]} />);
    expect(names()).toEqual(['Sesión a, tienda']);
    expect(readArgos().tabs.map((tab) => tab.id)).toEqual(['a', 'b']);
  });

  it('archivar la del frente no la deja sin pestaña mientras se la sigue viendo', () => {
    ['a', 'b'].forEach((id) => placeTab(id));
    render(<Bar sessions={[{ ...SESSIONS[0]!, archived: true }, SESSIONS[1]!]} />);
    expect(selected()).toBe('Sesión a');
    fireEvent.click(screen.getByRole('tab', { name: 'Sesión b, mi-app' }));
    expect(names()).toEqual(['Sesión b, mi-app']);
  });

  it('las flechas pasan de una pestaña a la otra', () => {
    ['a', 'b'].forEach((id) => placeTab(id));
    render(<Bar />);
    fireEvent.keyDown(screen.getByRole('tab', { selected: true }), { key: 'ArrowRight' });
    expect(selected()).toBe('Sesión b, mi-app');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Sesión b, mi-app');
  });
});
