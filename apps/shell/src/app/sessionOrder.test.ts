import { describe, expect, it } from 'vitest';
import type { AgentSessionSummary } from '@daimon/core';

import { canMove, moveGroup, movePatches, pinnedSessions, sessionGroup, sortSessions } from './sessionOrder';

const session = (id: string, extra: Partial<AgentSessionSummary> = {}): AgentSessionSummary => ({
  id,
  title: id,
  workspace: '',
  surface: 'editor',
  createdAt: 0,
  updatedAt: 0,
  ...extra,
});

const ids = (list: AgentSessionSummary[]) => list.map((s) => s.id);

describe('sortSessions', () => {
  it('fijadas primero', () => {
    expect(ids(sortSessions([session('a'), session('b', { pinned: true })]))).toEqual(['b', 'a']);
  });

  it('dentro del grupo, las que nunca se movieron arriba por fecha (lo nuevo aparece arriba); después las ordenadas a mano', () => {
    const sorted = sortSessions([
      session('vieja', { updatedAt: 1 }),
      session('nueva', { updatedAt: 9 }),
      session('segunda', { order: 1 }),
      session('primera', { order: 0 }),
    ]);
    expect(ids(sorted)).toEqual(['nueva', 'vieja', 'primera', 'segunda']);
  });

  it('una fijada con orden 0 no se mezcla con una no fijada con orden 0', () => {
    const sorted = sortSessions([session('suelta', { order: 0 }), session('fijada', { pinned: true, order: 0 })]);
    expect(ids(sorted)).toEqual(['fijada', 'suelta']);
  });
});

describe('mover una sesión', () => {
  const group = sortSessions([
    session('a', { updatedAt: 3 }),
    session('b', { updatedAt: 2 }),
    session('c', { updatedAt: 1 }),
  ]);

  it('la segunda hacia arriba queda primera, y las demás conservan su orden', () => {
    const patches = movePatches(group, 'b', -1);
    const order = new Map(group.map((s, i) => [s.id, i]));
    for (const p of patches) order.set(p.id, p.order);
    const result = [...order.entries()].sort((x, y) => x[1] - y[1]).map(([id]) => id);
    expect(result).toEqual(['b', 'a', 'c']);
  });

  it('no se puede subir la primera ni bajar la última', () => {
    expect(canMove(group, 'a', -1)).toBe(false);
    expect(canMove(group, 'c', 1)).toBe(false);
    expect(movePatches(group, 'a', -1)).toEqual([]);
    expect(canMove(group, 'b', 1)).toBe(true);
  });
});

describe('sessionGroup', () => {
  it('de las sesiones de su repo (como las agrupa la lista), las que tienen su mismo estado de fijada', () => {
    // El repo principal junta workspaces distintos ('', '.', worktrees de corridas):
    // el grupo es el de la lista, no el del texto exacto del workspace.
    const me = session('me', { workspace: '', updatedAt: 1 });
    const repoSessions = [
      me,
      session('worktree', { workspace: '.daimon-runtime/worktrees/run1', updatedAt: 5 }),
      session('fijada', { workspace: '.', pinned: true }),
    ];
    expect(sessionGroup(repoSessions, me).map((s) => s.id)).toEqual(['worktree', 'me']);
  });
});

describe('fijadas arriba de todo', () => {
  const a1 = session('a1', { workspace: 'repos/a', pinned: true, order: 1 });
  const b1 = session('b1', { workspace: 'repos/b', pinned: true, order: 0 });
  const a2 = session('a2', { workspace: 'repos/a' });
  const archivada = session('vieja', { workspace: 'repos/a', pinned: true, archived: true });

  it('las fijadas de todos los repos van juntas, en su orden; una archivada no', () => {
    expect(pinnedSessions([a1, a2, b1, archivada]).map((s) => s.id)).toEqual(['b1', 'a1']);
  });

  it('mover una fijada es moverla entre todas las fijadas; una suelta, dentro de su repo', () => {
    const all = [a1, a2, b1];
    expect(moveGroup(all, [a1, a2], a1).map((s) => s.id)).toEqual(['b1', 'a1']);
    expect(moveGroup(all, [a1, a2], a2).map((s) => s.id)).toEqual(['a2']);
  });
});
