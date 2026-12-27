import { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

import { isTauriRuntime } from './embeddedBrowser';
import { logger } from './logger';

export type ProgramId = 'cursor' | 'code' | 'files';

export const PROGRAM_LABELS: Record<ProgramId, string> = {
  cursor: 'Cursor',
  code: 'VS Code',
  files: 'Administrador de archivos',
};

const KNOWN: ProgramId[] = ['cursor', 'code', 'files'];

export interface DesktopOpeners {
  /** Los programas instalados, en el orden de `KNOWN`. El administrador de archivos está siempre. */
  programs: ProgramId[];
  openWindow: (sessionId: string, title: string) => Promise<void>;
  openIn: (program: ProgramId, folder: string) => Promise<void>;
}

const isAbsolute = (path: string) => path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\');

/**
 * La carpeta de una sesión como ruta completa. El host guarda vacío o `.` para
 * la instalación y rutas relativas a ella para los worktrees de las corridas;
 * el programa de afuera necesita la ruta entera.
 */
export function resolveSessionFolder(workspace: string, installRoot: string): string | null {
  const folder = workspace.trim();
  if (isAbsolute(folder)) return folder;
  const root = installRoot.trim().replace(/[\\/]+$/, '');
  if (!root) return null;
  const relative = folder.replace(/^\.([\\/]|$)/, '');
  if (!relative) return root;
  // Relativa es dentro de la instalación: un `..` la sacaría a cualquier lado.
  if (relative.split(/[\\/]/).includes('..')) return null;
  const separator = root.includes('\\') && !root.includes('/') ? '\\' : '/';
  return `${root}${separator}${relative}`;
}

/**
 * Abrir una sesión afuera de esta ventana: sola en una ventana nueva, o su
 * carpeta en otro programa. Sólo existe en la app de escritorio; en el
 * navegador o el teléfono es `null` y el menú no lo ofrece.
 */
export function useDesktopOpeners(): DesktopOpeners | null {
  const desktop = isTauriRuntime();
  const [programs, setPrograms] = useState<ProgramId[]>(['files']);

  useEffect(() => {
    if (!desktop) return;
    let cancelled = false;
    invoke<string[]>('installed_programs')
      .then((found) => {
        if (!cancelled) setPrograms(KNOWN.filter((program) => found.includes(program)));
      })
      .catch((cause: unknown) => logger.warn('No se pudo saber qué programas hay instalados', cause));
    return () => {
      cancelled = true;
    };
  }, [desktop]);

  return useMemo(
    () =>
      desktop
        ? {
            programs,
            openWindow: (sessionId: string, title: string) => invoke<void>('open_session_window', { sessionId, title }),
            openIn: (program: ProgramId, folder: string) => invoke<void>('open_folder_in', { program, path: folder }),
          }
        : null,
    [desktop, programs],
  );
}
