import { describe, expect, it } from 'vitest';

import {
  commitFilesCommand,
  edgePath,
  laneX,
  layoutGraph,
  parseCommitFiles,
  parseGraphLog,
  passingLanes,
  refLabel,
  type GraphCommit,
  type GraphRow,
} from './gitGraph';

/** Una línea como la escribe git con GRAPH_LOG_FORMAT. */
const line = (...fields: string[]) => fields.join('\x1f');

const c = (hash: string, parents: string[], refs: string[] = []): GraphCommit => ({
  hash, parents, refs, head: false, subject: hash, author: 'a', date: 'hace 1 h',
});

describe('parseGraphLog', () => {
  it('lee hash, padres, autor, fecha, refs y el asunto', () => {
    const out = [
      line('a1b2c3d', 'e4f5a6b 9c8d7e6', 'Lucas', 'hace 2 horas', 'HEAD -> main, origin/main, tag: v1', 'merge: una | con pipe'),
      line('e4f5a6b', '', 'Nacho', 'hace 3 días', '', 'primer commit'),
    ].join('\n');
    const [merge, root] = parseGraphLog(out);
    expect(merge).toEqual({
      hash: 'a1b2c3d',
      parents: ['e4f5a6b', '9c8d7e6'],
      author: 'Lucas',
      date: 'hace 2 horas',
      refs: ['main', 'origin/main', 'tag: v1'],
      head: true,
      subject: 'merge: una | con pipe',
    });
    expect(root!.parents).toEqual([]);
    expect(root!.head).toBe(false);
  });

  it('un | en el nombre del autor no corre los campos siguientes', () => {
    const [commit] = parseGraphLog(line('a1b2c3d', '', 'Ana | Equipo', 'hace 1 hora', 'feat/x', 'arreglo'));
    expect(commit).toMatchObject({ author: 'Ana | Equipo', date: 'hace 1 hora', refs: ['feat/x'], subject: 'arreglo' });
  });
});

describe('refLabel', () => {
  it('un tag se lee sin el prefijo de git; una rama queda igual', () => {
    expect(refLabel('tag: v1.2')).toBe('v1.2');
    expect(refLabel('feat/x')).toBe('feat/x');
  });
});

describe('layoutGraph', () => {
  it('una historia lineal va toda por el carril 0', () => {
    const rows = layoutGraph([c('c', ['b']), c('b', ['a']), c('a', [])]);
    expect(rows.map((r) => r.lane)).toEqual([0, 0, 0]);
    expect(rows[2]!.bottom).toEqual([]);
  });

  it('una rama abre un carril nuevo y el merge lo vuelve a juntar', () => {
    // m = merge de main (b) con feature (f); f sale de a.
    const rows = layoutGraph([
      c('m', ['b', 'f']),
      c('f', ['a']),
      c('b', ['a']),
      c('a', []),
    ]);
    expect(rows[0]!.lane).toBe(0);
    // el segundo padre abre el carril 1
    expect(rows[0]!.bottom).toEqual([
      { from: 0, to: 0, color: 0 },
      { from: 0, to: 1, color: 1 },
    ]);
    expect(rows[1]!.lane).toBe(1); // f va por su carril
    expect(rows[2]!.lane).toBe(0); // b sigue en main
    // en `a` convergen los dos carriles: el 1 se funde en el 0
    expect(rows[3]!.lane).toBe(0);
    expect(rows[3]!.top).toContainEqual({ from: 1, to: 0, color: 1 });
  });

  it('un carril que no toca la fila pasa derecho', () => {
    const rows = layoutGraph([
      c('m', ['b', 'f']),
      c('f', ['a']),
      c('b', ['a']),
      c('a', []),
    ]);
    // en la fila de `b` (carril 0) el carril 1 sigue de largo hacia `a`
    expect(rows[2]!.top).toContainEqual({ from: 1, to: 1, color: 1 });
    expect(rows[2]!.bottom).toContainEqual({ from: 1, to: 1, color: 1 });
  });

  it('informa cuántos carriles hacen falta, para el ancho del dibujo', () => {
    const rows = layoutGraph([c('m', ['b', 'f']), c('f', ['a']), c('b', ['a']), c('a', [])]);
    expect(Math.max(...rows.map((r) => r.width))).toBe(2);
  });

  it('un padre que no está en la ventana visible no rompe nada', () => {
    const rows = layoutGraph([c('b', ['a']), c('x', ['zzz'])]);
    expect(rows).toHaveLength(2);
  });
});

describe('archivos de un commit', () => {
  it('lee --name-status; en un renombre vale el nombre nuevo', () => {
    const out = 'M\tapps/shell/src/App.tsx\nA\tnuevo.ts\nR087\tviejo.ts\trenombrado.ts\nD\tborrado.ts\n';
    expect(parseCommitFiles(out)).toEqual([
      { code: 'M', path: 'apps/shell/src/App.tsx' },
      { code: 'A', path: 'nuevo.ts' },
      { code: 'R', path: 'renombrado.ts' },
      { code: 'D', path: 'borrado.ts' },
    ]);
  });

  it('el hash va pegado al comando: sólo se aceptan hashes', () => {
    expect(commitFilesCommand('a1b2c3d')).toContain(' a1b2c3d');
    expect(() => commitFilesCommand('a1b2; rm -rf ~')).toThrow();
  });
});

describe('geometría del grafo', () => {
  it('en el mismo carril la línea es recta; entre carriles, una curva con tangentes verticales', () => {
    expect(edgePath({ from: 0, to: 0, color: 0 }, 0, 13)).toBe(`M${laneX(0)} 0V13`);
    expect(edgePath({ from: 0, to: 1, color: 0 }, 0, 26)).toBe(
      `M${laneX(0)} 0C${laneX(0)} 13 ${laneX(1)} 13 ${laneX(1)} 26`,
    );
  });

  it('los carriles que siguen de largo salen una vez cada uno, con el color del primero', () => {
    const row = {
      bottom: [
        { from: 0, to: 0, color: 0 },
        { from: 1, to: 0, color: 1 },
        { from: 2, to: 2, color: 2 },
      ],
    } as unknown as GraphRow;
    expect(passingLanes(row)).toEqual([
      { lane: 0, color: 0 },
      { lane: 2, color: 2 },
    ]);
  });
});
