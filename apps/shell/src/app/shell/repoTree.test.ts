import { describe, expect, it } from 'vitest';

import { groupSessionsByRepo, repoLabel } from './repoTree';
import type { AgentSessionSummary } from '@daimon/core';

const INSTALL = '/home/ana/proyectos/daimon';

function s(id: string, workspace: string, extra: Partial<AgentSessionSummary> = {}): AgentSessionSummary {
  return { id, title: id, workspace, surface: 'editor', createdAt: 0, updatedAt: 0, ...extra };
}

/**
 * El panel mostraba un grupo por workspace, así que cada worktree de una
 * ejecución del equipo aparecía como si fuera otro repositorio, con el slug
 * entero de título (`DAIMON CORREG MULTIPLY PARA QUE...`). Un worktree es
 * trabajo SOBRE un repo, no un repo.
 */
describe('groupSessionsByRepo', () => {
  it('el checkout principal, su ruta absoluta y lo que cuelga del runtime son el mismo repo', () => {
    const repos = groupSessionsByRepo(
      [
        s('a', '.'),
        s('b', ''),
        s('c', INSTALL),
        s('d', '.daimon-runtime/worktrees/daimon-correg-multiply-20260804-172939-a1bf0dfa'),
        s('e', '.daimon-runtime/editor-e2e-source'),
      ],
      { installRoot: INSTALL, mainRepoName: 'daimon' },
    );

    expect(repos.map((r) => r.name)).toEqual(['daimon']);
    expect(repos[0]?.sessions.map((x) => x.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('un repo clonado en repos/ es su propio grupo, con el nombre limpio', () => {
    const repos = groupSessionsByRepo(
      [s('a', '.'), s('b', 'repos/mi-app'), s('c', 'repos/mi-app/paquetes/web')],
      { installRoot: INSTALL, mainRepoName: 'daimon' },
    );
    expect(repos.map((r) => r.name)).toEqual(['daimon', 'mi-app']);
    expect(repos[1]?.sessions.map((x) => x.id)).toEqual(['b', 'c']);
  });

  it('una carpeta del ordenador (modo Work) es su propio repo', () => {
    const repos = groupSessionsByRepo(
      [s('a', '/home/ana/proyectos/mi-juego')],
      { installRoot: INSTALL, mainRepoName: 'daimon' },
    );
    expect(repos.map((r) => r.name)).toEqual(['mi-juego']);
    expect(repos[0]?.workspace).toBe('/home/ana/proyectos/mi-juego');
  });

  it('el proyecto abierto en el editor aparece aunque todavía no tenga sesiones', () => {
    const repos = groupSessionsByRepo([], { installRoot: INSTALL, mainRepoName: 'daimon', editorWorkspace: 'repos/nuevo' });
    expect(repos.map((r) => r.name)).toEqual(['nuevo']);
    expect(repos[0]?.sessions).toEqual([]);
  });

  it('ordena por la sesión más reciente, con el repo del editor primero', () => {
    const repos = groupSessionsByRepo(
      [s('viejo', 'repos/a', { updatedAt: 10 }), s('nuevo', 'repos/b', { updatedAt: 99 }), s('main', '.', { updatedAt: 50 })],
      { installRoot: INSTALL, mainRepoName: 'daimon', editorWorkspace: '.' },
    );
    expect(repos.map((r) => r.name)).toEqual(['daimon', 'b', 'a']);
  });

  it('dentro de cada repo, las fijadas primero y después por más reciente', () => {
    const repos = groupSessionsByRepo(
      [
        s('vieja', '.', { updatedAt: 1 }),
        s('reciente', '.', { updatedAt: 100 }),
        s('fijada', '.', { updatedAt: 5, pinned: true }),
      ],
      { installRoot: INSTALL, mainRepoName: 'daimon' },
    );
    expect(repos[0]?.sessions.map((x) => x.id)).toEqual(['fijada', 'reciente', 'vieja']);
  });

  it('las archivadas no se listan pero se cuentan', () => {
    const repos = groupSessionsByRepo(
      [s('viva', '.'), s('guardada', '.', { archived: true })],
      { installRoot: INSTALL, mainRepoName: 'daimon' },
    );
    expect(repos[0]?.sessions.map((x) => x.id)).toEqual(['viva']);
    expect(repos[0]?.archived.map((x) => x.id)).toEqual(['guardada']);
  });

  // El workspace del editor puede ser el id de una carpeta abierta con File
  // System Access (`local:<uuid>`), no una ruta. EditorPanel lo resetea a ''
  // cuando termina de restaurar desde IndexedDB: si eso creara un grupo, el
  // panel mostraría una fila con nombre basura que se borra sola.
  it('un workspace local: del editor no crea ningún grupo', () => {
    const repos = groupSessionsByRepo([], {
      installRoot: INSTALL,
      mainRepoName: 'daimon',
      editorWorkspace: 'local:8f1c-42aa',
    });
    expect(repos).toEqual([]);
  });

  it('una sesión con la ruta absoluta de la instalación no abre un segundo grupo', () => {
    const repos = groupSessionsByRepo([s('a', '.'), s('b', INSTALL)], {
      installRoot: INSTALL,
      mainRepoName: 'daimon',
    });
    expect(repos.map((r) => r.name)).toEqual(['daimon']);
  });

  // Sin installRoot no hay forma de reconocer la ruta absoluta del checkout.
  // Antes se degradaba en silencio a "es otro repo"; ahora se declara.
  it('sin installRoot, una ruta absoluta desconocida sigue siendo su propio repo', () => {
    const repos = groupSessionsByRepo([s('a', '/home/ana/proyectos/mi-juego')], {
      mainRepoName: 'daimon',
    });
    expect(repos.map((r) => r.name)).toEqual(['mi-juego']);
  });
});

describe('repoLabel', () => {
  it('usa el último tramo, sin repos/ y sin barras finales', () => {
    expect(repoLabel('repos/mi-app/')).toBe('mi-app');
    expect(repoLabel('/home/ana/proyectos/mi-juego')).toBe('mi-juego');
    expect(repoLabel('')).toBe('');
  });
});
