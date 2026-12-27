import { useCallback, useEffect, useState } from 'react';

import { fetchJson } from '../app/http';
import { logger } from '../app/logger';
import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';
import { fetchWorkspaceImage, type FileNode, type WorkspaceFilesApi } from './useWorkspaceFiles';
import { messageOf } from '../app/errorText';

/**
 * Una carpeta de la sesión que está fuera del repo de Daimon llega como ruta absoluta (la que se
 * eligió en Work o con «Abrir carpeta local…»). Las del repo son relativas ("" = el repo entero).
 */
export function isAbsoluteWorkspace(workspace: string): boolean {
  return workspace.startsWith('/') || /^[A-Za-z]:[\\/]/.test(workspace);
}

/**
 * El nombre que se muestra de la carpeta de la sesión. Antes, una carpeta de afuera no estaba entre
 * las opciones del Editor y caía a «daimon» (16/11: una sesión de tienda decía daimon).
 */
export function workspaceLabelFor(workspace: string, choices: Array<{ id: string; label: string }>): string {
  if (isAbsoluteWorkspace(workspace)) {
    return workspace.split(/[\\/]/).filter(Boolean).pop() ?? workspace;
  }
  return choices.find((choice) => choice.id === workspace)?.label ?? 'daimon';
}

const BASE = `${LOCAL_HOST_BASE_URL}/v1/workspace`;

/**
 * Árbol, lectura y escritura de una carpeta de afuera del repo (`/v1/workspace/*` en el host, con las
 * mismas raíces que el modo Work y sin claves). Sin carpeta (`root` null) no le pide nada al host.
 */
export function useExternalWorkspaceFiles(root: string | null): WorkspaceFilesApi {
  const [files, setFiles] = useState<FileNode[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!root) return;
    try {
      setFiles(await fetchJson<FileNode[]>(`${BASE}/files?root=${encodeURIComponent(root)}`));
      setLoadError(null);
    } catch (e) {
      logger.error('Error cargando la carpeta:', e);
      setLoadError(messageOf(e));
    } finally {
      setLoaded(true);
    }
  }, [root]);

  useEffect(() => {
    setFiles([]);
    setLoaded(false);
    void refresh();
  }, [refresh]);

  const readFile = useCallback(
    async (path: string): Promise<string> => {
      if (!root) throw new Error('No hay una carpeta abierta.');
      const data = await fetchJson<{ content?: string }>(
        `${BASE}/read?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`,
        { fallbackError: 'Error al leer archivo' },
      );
      return data.content ?? '';
    },
    [root],
  );

  const writeFile = useCallback(
    async (path: string, content: string): Promise<void> => {
      if (!root) throw new Error('No hay una carpeta abierta.');
      await fetchJson<unknown>(`${BASE}/write`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ root, path, content }),
        fallbackError: 'Error al guardar archivo',
      });
    },
    [root],
  );

  const readImage = useCallback(
    (path: string): Promise<Blob> => {
      if (!root) return Promise.reject(new Error('No hay una carpeta abierta.'));
      return fetchWorkspaceImage(path, root);
    },
    [root],
  );

  return { files, loaded, loadError, refresh, readFile, writeFile, readImage };
}
