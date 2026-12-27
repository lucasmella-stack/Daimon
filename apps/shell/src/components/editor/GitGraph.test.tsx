// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { GraphCommit } from '../../app/gitGraph';
import { GitGraph } from './GitGraph';

afterEach(cleanup);

const commit = (hash: string, parents: string[], refs: string[] = [], head = false): GraphCommit => ({
  hash, parents, refs, head, subject: `asunto ${hash}`, author: 'Lucas', date: 'hace 1 h',
});

/** Lo que el grafo necesita para desplegar archivos; los tests que no lo miran usan esto. */
const extra = { loadFiles: async () => [], onOpenFile: () => {} };

const commits = [
  commit('m', ['b', 'f'], ['main', 'origin/main'], true),
  commit('f', ['a'], ['feat/x', 'tag: v1']),
  commit('b', ['a'], ['origin/solo']),
  commit('a', []),
];

describe('GitGraph', () => {
  it('dibuja una fila por commit con su asunto', () => {
    render(<GitGraph {...extra} commits={commits} currentBranch="main" localBranches={["main", "feat/x"]} busy={false} onCheckout={() => {}} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    expect(screen.getByText('asunto m')).toBeTruthy();
  });

  it('tocar una rama local cambia a esa rama', () => {
    const onCheckout = vi.fn();
    render(<GitGraph {...extra} commits={commits} currentBranch="main" localBranches={["main", "feat/x"]} busy={false} onCheckout={onCheckout} />);
    fireEvent.click(screen.getByRole('button', { name: 'feat/x' }));
    expect(onCheckout).toHaveBeenCalledWith('feat/x');
  });

  it('una rama local con barra en el nombre sigue siendo local', () => {
    // Regresión: se decidía por la barra y `feat/x` pasaba por remota.
    render(<GitGraph {...extra} commits={commits} currentBranch="main" localBranches={["main", "feat/x"]} busy={false} onCheckout={() => {}} />);
    expect(screen.getByRole('button', { name: 'feat/x' })).toBeTruthy();
  });

  it('la rama actual, las remotas y los tags no son botones', () => {
    render(<GitGraph {...extra} commits={commits} currentBranch="main" localBranches={["main", "feat/x"]} busy={false} onCheckout={() => {}} />);
    for (const label of ['main', 'origin/solo', 'v1']) {
      expect(screen.queryByRole('button', { name: label })).toBeNull();
      expect(screen.getByText(label)).toBeTruthy();
    }
  });

  it('mientras git trabaja no se puede cambiar de rama', () => {
    render(<GitGraph {...extra} commits={commits} currentBranch="main" localBranches={["main", "feat/x"]} busy onCheckout={() => {}} />);
    expect((screen.getByRole('button', { name: 'feat/x' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('tocar un commit despliega sus archivos, y tocar uno lo abre', async () => {
    const loadFiles = vi.fn(async () => [
      { code: 'M', path: 'apps/shell/src/App.tsx' },
      { code: 'D', path: 'viejo.ts' },
    ]);
    const onOpenFile = vi.fn();
    render(<GitGraph commits={commits} currentBranch="main" localBranches={["main"]} busy={false} onCheckout={() => {}} loadFiles={loadFiles} onOpenFile={onOpenFile} />);
    const subject = screen.getByRole('button', { name: 'asunto f' });
    fireEvent.click(subject);

    expect(loadFiles).toHaveBeenCalledWith('f');
    expect(subject.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(await screen.findByRole('button', { name: /App\.tsx/ }));
    expect(onOpenFile).toHaveBeenCalledWith('apps/shell/src/App.tsx');
    // Un archivo borrado en ese commit ya no existe: no se puede abrir.
    expect((screen.getByRole('button', { name: /viejo\.ts/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('si git falla al listar los archivos, se ve el error', async () => {
    const loadFiles = vi.fn(async () => {
      throw new Error('fatal: bad object');
    });
    render(<GitGraph commits={commits} currentBranch="main" localBranches={["main"]} busy={false} onCheckout={() => {}} loadFiles={loadFiles} onOpenFile={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'asunto f' }));
    expect((await screen.findByRole('alert')).textContent).toContain('fatal: bad object');
  });

  it('tocar el chip de una rama cambia de rama sin desplegar el commit', () => {
    const loadFiles = vi.fn(async () => []);
    const onCheckout = vi.fn();
    render(<GitGraph commits={commits} currentBranch="main" localBranches={["main", "feat/x"]} busy={false} onCheckout={onCheckout} loadFiles={loadFiles} onOpenFile={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'feat/x' }));
    expect(onCheckout).toHaveBeenCalledWith('feat/x');
    expect(loadFiles).not.toHaveBeenCalled();
  });

  it('sin commits lo dice en vez de quedar en blanco', () => {
    render(<GitGraph {...extra} commits={[]} currentBranch="" localBranches={[]} busy={false} onCheckout={() => {}} />);
    expect(screen.getByText('Sin historial todavía.')).toBeTruthy();
  });
});

describe('visibleRefs', () => {
  it('saca origin/HEAD y la remota que repite a la local del mismo commit', async () => {
    const { visibleRefs } = await import('../../app/gitGraph');
    const out = visibleRefs(['main', 'origin/main', 'origin/HEAD'], new Set(['main']), 'main');
    expect(out.map((r) => r.ref)).toEqual(['main']);
  });

  it('la rama actual va primero, después locales, tags y remotas', async () => {
    const { visibleRefs } = await import('../../app/gitGraph');
    const out = visibleRefs(['origin/x', 'tag: v1', 'feat/y', 'main'], new Set(['main', 'feat/y']), 'main');
    expect(out.map((r) => r.ref)).toEqual(['main', 'feat/y', 'tag: v1', 'origin/x']);
  });
});
