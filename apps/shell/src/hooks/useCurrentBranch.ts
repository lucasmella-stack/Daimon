import { useEffect, useState } from 'react';

import { runHostCommand } from '../app/hostCommands';

/**
 * La rama del repo de Daimon, para el Resumen del editor. Un solo comando y
 * sólo cuando hace falta: `useGitRepo` corre cinco y vive en la vista Git.
 *
 * `enabled` es "la carpeta de trabajo es el repo de Daimon o una carpeta suya":
 * el comando corre en ese repo, así que para un repo clonado o una carpeta
 * local la rama sería otra y no se muestra.
 */
export function useCurrentBranch(enabled: boolean): string | null {
  const [branch, setBranch] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) {
      setBranch(null);
      return;
    }
    let cancelled = false;
    runHostCommand('git branch --show-current')
      .then((result) => {
        if (cancelled) return;
        const name = result.stdout.trim();
        setBranch(result.exitCode === 0 && name ? name : null);
      })
      .catch(() => {
        // Sin host no hay rama que mostrar: la fila se esconde, el resto del Resumen sigue.
        if (!cancelled) setBranch(null);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return enabled ? branch : null;
}
