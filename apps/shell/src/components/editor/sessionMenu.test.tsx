// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { AgentSessionSummary } from '@daimon/core';

import { openerActions, sessionMenuItems } from './sessionMenu';

const s: AgentSessionSummary = { id: 's1', title: 'Uno', workspace: '', surface: 'editor', createdAt: 0, updatedAt: 0 };

describe('sessionMenuItems', () => {
  it('las opciones en el orden de Claude', () => {
    const items = sessionMenuItems(s, { rename: () => {}, setFlags: () => {}, move: () => {}, canMoveUp: true, canMoveDown: true });
    expect(items.map((i) => i.label)).toEqual([
      'Cambiar nombre',
      'Fijar',
      'Marcar como no leído',
      'Mover hacia arriba',
      'Mover hacia abajo',
      'Archivar',
    ]);
  });

  it('Eliminar va último, en rojo y separado, sólo si se puede borrar', () => {
    const remove = vi.fn();
    const items = sessionMenuItems(s, { rename: () => {}, remove, canMoveUp: false, canMoveDown: false });
    const last = items[items.length - 1]!;
    expect(last).toMatchObject({ id: 'delete', label: 'Eliminar', danger: true, divider: true });
    last.onSelect();
    expect(remove).toHaveBeenCalledOnce();
    expect(sessionMenuItems(s, { rename: () => {}, canMoveUp: false, canMoveDown: false }).some((i) => i.id === 'delete')).toBe(false);
    // Solo, no necesita divisoria.
    expect(sessionMenuItems(s, { remove, canMoveUp: false, canMoveDown: false })[0]).toMatchObject({ id: 'delete', divider: false });
  });

  it('sin lugar arriba no ofrece subir; una no leída ofrece marcarla leída', () => {
    const items = sessionMenuItems({ ...s, unread: true }, { setFlags: () => {}, move: () => {}, canMoveUp: false, canMoveDown: true });
    const labels = items.map((i) => i.label);
    expect(labels).not.toContain('Mover hacia arriba');
    expect(labels).toContain('Marcar como leído');
  });

  it('marcar como no leído pide unread: true', () => {
    const setFlags = vi.fn();
    const items = sessionMenuItems(s, { setFlags, canMoveUp: false, canMoveDown: false });
    items.find((i) => i.label === 'Marcar como no leído')!.onSelect?.();
    expect(setFlags).toHaveBeenCalledWith({ unread: true });
  });
});

describe('sessionMenuItems · modo Argos', () => {
  it('va primero y separado del resto; adentro ofrece salir', () => {
    const toggle = vi.fn();
    const base = { rename: () => {}, canMoveUp: false, canMoveDown: false };
    const items = sessionMenuItems(s, { ...base, argos: { active: false, toggle } });
    expect(items.map((i) => i.label)).toEqual(['Modo Argos', 'Cambiar nombre']);
    expect(items[1]).toMatchObject({ divider: true });
    items[0]!.onSelect();
    expect(toggle).toHaveBeenCalledOnce();
    expect(sessionMenuItems(s, { ...base, argos: { active: true, toggle } })[0]).toMatchObject({ label: 'Salir del modo Argos' });
  });

  it('una archivada no lo ofrece', () => {
    const items = sessionMenuItems({ ...s, archived: true }, { rename: () => {}, canMoveUp: false, canMoveDown: false, argos: { active: false, toggle: () => {} } });
    expect(items.map((i) => i.label)).toEqual(['Cambiar nombre']);
  });
});

describe('sessionMenuItems · abrir en', () => {
  const sub = (items: ReturnType<typeof sessionMenuItems>) => items.find((i) => i.id === 'open')?.submenu ?? [];

  it('todo lo de abrir va en un submenú "Abrir en", como en Claude, antes de Cambiar nombre', () => {
    const items = sessionMenuItems(s, {
      openSplit: () => {},
      openWindow: () => {},
      openIn: [
        { program: 'code', onSelect: () => {} },
        { program: 'files', onSelect: () => {} },
      ],
      rename: () => {},
      canMoveUp: false,
      canMoveDown: false,
    });
    expect(items.map((i) => i.label)).toEqual(['Abrir en', 'Cambiar nombre']);
    expect(sub(items).map((i) => i.label)).toEqual(['Abrir al lado', 'Nueva ventana', 'VS Code', 'Administrador de archivos']);
    expect(sub(items).find((i) => i.label === 'VS Code')?.section).toBe('Abrir en');
  });

  it('elegir Abrir al lado la abre', () => {
    const openSplit = vi.fn();
    const items = sessionMenuItems(s, { openSplit, canMoveUp: false, canMoveDown: false });
    sub(items).find((i) => i.label === 'Abrir al lado')!.onSelect();
    expect(openSplit).toHaveBeenCalledOnce();
  });

  it('sin nada para abrir no hay submenú', () => {
    const labels = sessionMenuItems(s, { rename: () => {}, canMoveUp: false, canMoveDown: false }).map((i) => i.label);
    expect(labels).toEqual(['Cambiar nombre']);
  });
});

describe('openerActions', () => {
  const openers = { programs: ['code', 'files'] as const, openWindow: vi.fn(async () => {}), openIn: vi.fn(async () => {}) };
  const desktop = { ...openers, programs: [...openers.programs] };

  it('fuera de la app de escritorio no ofrece nada', () => {
    expect(openerActions(s, null, '/home/ana/daimon', vi.fn())).toEqual({});
  });

  it('abre la carpeta resuelta contra la instalación, en el programa elegido', () => {
    const actions = openerActions({ ...s, workspace: 'repos/app' }, desktop, '/home/ana/daimon', vi.fn());
    expect(actions.openIn?.map((o) => o.program)).toEqual(['code', 'files']);
    actions.openIn?.[0]!.onSelect();
    expect(desktop.openIn).toHaveBeenCalledWith('code', '/home/ana/daimon/repos/app');
    actions.openWindow?.();
    expect(desktop.openWindow).toHaveBeenCalledWith('s1', 'Uno');
  });

  it('sin saber dónde está la carpeta no ofrece Abrir en, pero sí la ventana nueva', () => {
    const actions = openerActions({ ...s, workspace: 'repos/app' }, desktop, '', vi.fn());
    expect(actions.openIn).toBeUndefined();
    expect(actions.openWindow).toBeDefined();
  });

  it('si el programa no abre, se avisa', async () => {
    const onError = vi.fn();
    const failing = { ...desktop, openIn: vi.fn(async () => Promise.reject(new Error('No encontré «code» instalado.'))) };
    openerActions({ ...s, workspace: '/abs' }, failing, '', onError).openIn?.[0]!.onSelect();
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith('No encontré «code» instalado.'));
  });
});
