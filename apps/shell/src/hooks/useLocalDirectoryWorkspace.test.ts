// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const store = vi.hoisted(() => ({ saved: null as unknown, cleared: 0 }));
vi.mock('./idbDirectoryHandle', () => ({
  loadDirectoryHandle: async () => store.saved,
  saveDirectoryHandle: async () => {},
  clearDirectoryHandle: async () => {
    store.cleared += 1;
  },
}));

import { logger } from '../app/logger';
import { useLocalDirectoryWorkspace } from './useLocalDirectoryWorkspace';

type Tree = { [name: string]: Tree | string };

/** Una carpeta en memoria con lo justo de FileSystemDirectoryHandle. */
function folder(name: string, tree: Tree, opts: { failListing?: string } = {}): FileSystemDirectoryHandle {
  const handle = {
    kind: 'directory',
    name,
    queryPermission: async () => 'granted',
    requestPermission: async () => 'granted',
    async *entries() {
      if (opts.failListing) throw new Error(opts.failListing);
      for (const [child, value] of Object.entries(tree)) {
        yield [child, typeof value === 'string' ? { kind: 'file', name: child } : folder(child, value)];
      }
    },
    async getDirectoryHandle(child: string) {
      const value = tree[child];
      if (!value || typeof value === 'string') throw new DOMException('no está', 'NotFoundError');
      return folder(child, value);
    },
  };
  return handle as unknown as FileSystemDirectoryHandle;
}

afterEach(() => {
  store.saved = null;
  store.cleared = 0;
  vi.restoreAllMocks();
});

describe('useLocalDirectoryWorkspace', () => {
  it('una carpeta vacía queda leída, no "cargando"', async () => {
    store.saved = folder('vacia', {});
    const { result } = renderHook(() => useLocalDirectoryWorkspace());
    await waitFor(() => expect(result.current.restoring).toBe(false));
    expect(result.current.isOpen).toBe(true);
    expect(result.current.filesApi.files).toEqual([]);
    expect(result.current.filesApi.loaded).toBe(true);
    expect(result.current.filesApi.loadError).toBeNull();
  });

  it('si no se puede listar (permiso revocado, carpeta borrada), el árbol lo dice', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    store.saved = folder('rota', {}, { failListing: 'Permiso revocado' });
    const { result } = renderHook(() => useLocalDirectoryWorkspace());
    await waitFor(() => expect(result.current.restoring).toBe(false));
    expect(result.current.filesApi.loaded).toBe(true);
    expect(result.current.filesApi.loadError).toBe('Permiso revocado');
    expect(logger.error).toHaveBeenCalled();
  });

  it('carpetas primero, sin node_modules ni .git, y con .git es un repo', async () => {
    store.saved = folder('proyecto', {
      'z.ts': 'x',
      node_modules: { 'pkg.js': 'x' },
      '.git': { HEAD: 'x' },
      src: { 'a.ts': 'x' },
      'README.md': 'x',
    });
    const { result } = renderHook(() => useLocalDirectoryWorkspace());
    await waitFor(() => expect(result.current.filesApi.loaded).toBe(true));
    expect(result.current.filesApi.files.map((node) => node.path)).toEqual(['src', 'README.md', 'z.ts']);
    expect(result.current.filesApi.files[0]!.children?.map((node) => node.path)).toEqual(['src/a.ts']);
    expect(result.current.isRepo).toBe(true);
    expect(result.current.id).toBe('local:proyecto');
  });

  it('cerrar la carpeta borra el árbol, el error y lo guardado', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    store.saved = folder('rota', {}, { failListing: 'Permiso revocado' });
    const { result } = renderHook(() => useLocalDirectoryWorkspace());
    await waitFor(() => expect(result.current.filesApi.loadError).toBe('Permiso revocado'));
    await act(async () => {
      await result.current.close();
    });
    expect(result.current.isOpen).toBe(false);
    expect(result.current.filesApi.loaded).toBe(false);
    expect(result.current.filesApi.loadError).toBeNull();
    expect(result.current.id).toBe('');
    expect(store.cleared).toBe(1);
  });
});
