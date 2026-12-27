import { useCallback, useEffect, useState } from 'react';

import { fetchJson, hostHeaders } from '../app/http';
import { logger } from '../app/logger';
import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';
import { messageOf } from '../app/errorText';

export interface FileNode {
  name: string;
  path: string;
  isDir: boolean;
  children?: FileNode[];
}

export interface WorkspaceFilesApi {
  files: FileNode[];
  /** Ya respondió el host al menos una vez: sin esto, una carpeta vacía parecía "cargando" para siempre. */
  loaded: boolean;
  /** Por qué no se pudieron leer los archivos (se muestra, no sólo se loguea). */
  loadError: string | null;
  refresh: () => Promise<void>;
  /** Reads a file from the host; throws with the server detail on failure. */
  readFile: (path: string) => Promise<string>;
  /** Writes a file on the host; throws with the server detail on failure. */
  writeFile: (path: string, content: string) => Promise<void>;
  /** Los bytes de una imagen, para mostrarla. Sin esto, la carpeta no sabe servir imágenes. */
  readImage?: (path: string) => Promise<Blob>;
}

const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i;

/** Una imagen que el Editor muestra en vez de abrirla como texto (el SVG no: es texto y se edita). */
export function isImagePath(path: string): boolean {
  return IMAGE_FILE.test(path);
}

/** Pide una imagen al host (`/v1/workspace/image`); sin `root`, sale del repo de Daimon. */
export async function fetchWorkspaceImage(path: string, root?: string): Promise<Blob> {
  const query = new URLSearchParams(root ? { root, path } : { path });
  const response = await fetch(`${LOCAL_HOST_BASE_URL}/v1/workspace/image?${query}`, { headers: hostHeaders() });
  if (!response.ok) {
    const detail = await response
      .json()
      .then((body: { detail?: unknown }) => (typeof body.detail === 'string' ? body.detail : ''))
      .catch(() => '');
    throw new Error(detail || `No se pudo traer la imagen (${response.status}).`);
  }
  return response.blob();
}

/** Locates a node by its repo-relative path, descending only matching branches. */
export function findNodeByPath(nodes: FileNode[], path: string): FileNode | null {
  if (!path) return null;
  for (const node of nodes) {
    if (node.path === path) return node;
    if (node.isDir && node.children && path.startsWith(`${node.path}/`)) {
      const found = findNodeByPath(node.children, path);
      if (found) return found;
    }
  }
  return null;
}

/** Flat list of every non-directory node — quick-open and name search feed on this. */
export function flattenFiles(nodes: FileNode[]): Array<{ name: string; path: string }> {
  const out: Array<{ name: string; path: string }> = [];
  for (const node of nodes) {
    if (node.isDir) {
      if (node.children) out.push(...flattenFiles(node.children));
    } else {
      out.push({ name: node.name, path: node.path });
    }
  }
  return out;
}

/** Workspace tree + read/write against the host editor endpoints. */
export function useWorkspaceFiles(): WorkspaceFilesApi {
  const [files, setFiles] = useState<FileNode[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setFiles(await fetchJson<FileNode[]>(`${LOCAL_HOST_BASE_URL}/v1/editor/files`));
      setLoadError(null);
    } catch (e) {
      logger.error('Error cargando archivos del host:', e);
      setLoadError(messageOf(e));
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const readFile = useCallback(async (path: string): Promise<string> => {
    const data = await fetchJson<{ content?: string }>(
      `${LOCAL_HOST_BASE_URL}/v1/editor/read?path=${encodeURIComponent(path)}`,
      { fallbackError: 'Error al leer archivo' },
    );
    return data.content ?? '';
  }, []);

  const writeFile = useCallback(async (path: string, content: string): Promise<void> => {
    await fetchJson<unknown>(`${LOCAL_HOST_BASE_URL}/v1/editor/write`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, content }),
      fallbackError: 'Error al guardar archivo',
    });
  }, []);

  const readImage = useCallback((path: string) => fetchWorkspaceImage(path), []);

  return { files, loaded, loadError, refresh, readFile, writeFile, readImage };
}
