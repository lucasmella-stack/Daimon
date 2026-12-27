import { useCallback, useEffect, useState } from 'react';

import { messageOf } from '../app/errorText';
import { deleteKey, fetchKeyNames, saveKey } from '../app/projectVault';

export interface ProjectVaultApi {
  /** De qué proyecto es. */
  workspace: string;
  /** `null` mientras no se leyó. */
  names: string[] | null;
  error: string | null;
  save: (name: string, value: string) => Promise<void>;
  remove: (name: string) => Promise<void>;
}

/** Las claves del proyecto, por nombre. Sin `enabled` no se pide nada. */
export function useProjectVault(workspace: string, enabled: boolean): ProjectVaultApi {
  const [read, setRead] = useState<{ workspace: string; names: string[] | null; error: string | null } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    fetchKeyNames(workspace)
      .then((names) => current && setRead({ workspace, names, error: null }))
      .catch((cause: unknown) => current && setRead({ workspace, names: null, error: messageOf(cause, 'No se pudo leer la bóveda.') }));
    return () => {
      current = false;
    };
  }, [workspace, enabled]);

  const update = useCallback(
    (change: (names: string[]) => string[]) =>
      setRead((prev) => (prev?.workspace === workspace ? { workspace, names: change(prev.names ?? []), error: null } : prev)),
    [workspace],
  );
  const save = useCallback(
    async (name: string, value: string) => {
      const saved = await saveKey(workspace, name, value);
      update((names) => [...new Set([...names, saved])].sort());
    },
    [update, workspace],
  );
  const remove = useCallback(
    async (name: string) => {
      await deleteKey(workspace, name);
      update((names) => names.filter((other) => other !== name));
    },
    [update, workspace],
  );
  // Al cambiar de proyecto, lo del anterior no se muestra ni un instante.
  const mine = read?.workspace === workspace ? read : null;
  return { workspace, names: mine?.names ?? null, error: mine?.error ?? null, save, remove };
}
