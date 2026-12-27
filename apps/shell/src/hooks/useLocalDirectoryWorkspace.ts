import { useCallback, useEffect, useMemo, useState } from 'react';

import { logger } from '../app/logger';
import { notify } from '../app/notify';
import {
  clearDirectoryHandle,
  loadDirectoryHandle,
  saveDirectoryHandle,
} from './idbDirectoryHandle';
import type { FileNode, WorkspaceFilesApi } from './useWorkspaceFiles';
import { messageOf } from '../app/errorText';

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  '__pycache__',
  '.pytest_cache',
  '.daimon-runtime',
  'dist',
  'build',
]);

const LOCAL_WORKSPACE_PREFIX = 'local:';

export function localWorkspaceId(name: string): string {
  return `${LOCAL_WORKSPACE_PREFIX}${name}`;
}

export function isLocalWorkspaceId(value: string): boolean {
  return value.startsWith(LOCAL_WORKSPACE_PREFIX);
}

async function buildTree(dir: FileSystemDirectoryHandle, prefix = ''): Promise<FileNode[]> {
  const entries: Array<[string, FileSystemHandle]> = [];
  for await (const entry of dir.entries()) {
    entries.push(entry);
  }

  entries.sort(([aName, aHandle], [bName, bHandle]) => {
    if (aHandle.kind !== bHandle.kind) return aHandle.kind === 'directory' ? -1 : 1;
    return aName.localeCompare(bName, undefined, { sensitivity: 'base' });
  });

  const tree: FileNode[] = [];
  for (const [name, handle] of entries) {
    if (handle.kind === 'directory' && IGNORED_DIRS.has(name)) continue;
    const path = prefix ? `${prefix}/${name}` : name;
    const isDir = handle.kind === 'directory';
    tree.push({
      name,
      path,
      isDir,
      children: isDir ? await buildTree(handle as FileSystemDirectoryHandle, path) : undefined,
    });
  }
  return tree;
}

async function resolveFileHandle(
  root: FileSystemDirectoryHandle,
  path: string,
  create = false,
): Promise<FileSystemFileHandle> {
  const parts = path.split('/').filter(Boolean);
  const fileName = parts.pop();
  if (!fileName) throw new Error('Ruta de archivo vacia.');

  let dir = root;
  for (const part of parts) {
    dir = await dir.getDirectoryHandle(part, { create });
  }
  return dir.getFileHandle(fileName, { create });
}

async function hasGitDirectory(root: FileSystemDirectoryHandle): Promise<boolean> {
  try {
    await root.getDirectoryHandle('.git');
    return true;
  } catch {
    return false;
  }
}

const PERMISSION: FileSystemHandlePermissionDescriptor = { mode: 'readwrite' };

async function ensurePermission(root: FileSystemDirectoryHandle): Promise<boolean> {
  if ((await root.queryPermission(PERMISSION)) === 'granted') return true;
  return (await root.requestPermission(PERMISSION)) === 'granted';
}

export function useLocalDirectoryWorkspace() {
  const [root, setRoot] = useState<FileSystemDirectoryHandle | null>(null);
  const [files, setFiles] = useState<FileNode[]>([]);
  // Ya se leyó el árbol de la carpeta abierta: vacía no es "cargando".
  const [listed, setListed] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [isRepo, setIsRepo] = useState(false);
  // True until we've checked IndexedDB for a previously-opened folder, so the
  // editor doesn't reset the workspace selection before restore finishes.
  const [restoring, setRestoring] = useState(true);

  const supported = typeof window !== 'undefined' && 'showDirectoryPicker' in window;

  const refreshRoot = useCallback(async (nextRoot: FileSystemDirectoryHandle) => {
    try {
      const [nextFiles, nextIsRepo] = await Promise.all([
        buildTree(nextRoot),
        hasGitDirectory(nextRoot),
      ]);
      setFiles(nextFiles);
      setIsRepo(nextIsRepo);
      setListError(null);
    } catch (error) {
      // Permiso revocado, carpeta borrada: el árbol lo dice (y quien llamó lo sigue manejando).
      setListError(messageOf(error));
      throw error;
    } finally {
      setListed(true);
    }
  }, []);

  const adopt = useCallback(
    async (nextRoot: FileSystemDirectoryHandle) => {
      setRoot(nextRoot);
      setName(nextRoot.name);
      await refreshRoot(nextRoot);
    },
    [refreshRoot],
  );

  // Restore the last-opened folder across reloads / view switches. The handle
  // lives in IndexedDB; if its permission is still granted we reopen silently,
  // otherwise we keep it stashed for a one-click restore() on a user gesture.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const saved = await loadDirectoryHandle();
        if (cancelled || !saved) return;
        if ((await saved.queryPermission(PERMISSION)) === 'granted') {
          await adopt(saved);
        }
      } catch (error) {
        logger.error('Error restaurando carpeta local:', error);
      } finally {
        if (!cancelled) setRestoring(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [adopt]);

  const open = useCallback(async (): Promise<{ id: string; name: string } | null> => {
    const showDirectoryPicker = window.showDirectoryPicker;
    if (!supported || !showDirectoryPicker) {
      notify('Abrir carpetas locales requiere Chrome/Edge o la app de escritorio.', "error");
      return null;
    }

    try {
      const nextRoot = await showDirectoryPicker({ mode: 'readwrite' });
      if (!(await ensurePermission(nextRoot))) return null;
      await adopt(nextRoot);
      void saveDirectoryHandle(nextRoot);
      return { id: localWorkspaceId(nextRoot.name), name: nextRoot.name };
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return null;
      logger.error('Error abriendo carpeta local:', error);
      notify(messageOf(error, 'No pude abrir la carpeta local.'), "error");
      return null;
    }
  }, [adopt, supported]);

  // Re-grant permission for a restored handle that needs a user gesture.
  const restore = useCallback(async (): Promise<boolean> => {
    const saved = await loadDirectoryHandle();
    if (!saved) return false;
    if (!(await ensurePermission(saved))) return false;
    await adopt(saved);
    return true;
  }, [adopt]);

  const close = useCallback(async () => {
    setRoot(null);
    setFiles([]);
    setListed(false);
    setListError(null);
    setName('');
    setIsRepo(false);
    await clearDirectoryHandle();
  }, []);

  const refresh = useCallback(async () => {
    if (!root) return;
    await refreshRoot(root);
  }, [refreshRoot, root]);

  const readFile = useCallback(
    async (path: string): Promise<string> => {
      if (!root) throw new Error('No hay carpeta local abierta.');
      const fileHandle = await resolveFileHandle(root, path);
      return (await fileHandle.getFile()).text();
    },
    [root],
  );

  const writeFile = useCallback(
    async (path: string, content: string): Promise<void> => {
      if (!root) throw new Error('No hay carpeta local abierta.');
      if (!(await ensurePermission(root))) throw new Error('Permiso de escritura denegado.');
      const fileHandle = await resolveFileHandle(root, path, true);
      const writable = await fileHandle.createWritable();
      try {
        await writable.write(content);
      } finally {
        await writable.close();
      }
      await refreshRoot(root);
    },
    [refreshRoot, root],
  );

  const filesApi = useMemo<WorkspaceFilesApi>(
    () => ({ files, loaded: listed, loadError: listError, refresh, readFile, writeFile }),
    [files, listed, listError, readFile, refresh, writeFile],
  );

  return {
    filesApi,
    id: name ? localWorkspaceId(name) : '',
    isOpen: Boolean(root),
    isRepo,
    name,
    open,
    restore,
    close,
    restoring,
    supported,
  };
}
