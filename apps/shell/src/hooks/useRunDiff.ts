import { useEffect, useRef, useState } from 'react';

import { parseUnifiedDiff, type DiffFile } from '../app/diff';
import { fetchJson } from '../app/http';
import { logger } from '../app/logger';
import { AGENT_KERNEL_BASE } from './useAgentKernel';
import { messageOf } from '../app/errorText';

const DIFF_POLL_MS = 2000;

interface DiffWire {
  run_id: string;
  status: string;
  diff: string;
  checksum: string;
}

export interface RunDiffState {
  files: DiffFile[];
  /** Salida de `git status --short` del worktree, tal como la manda el host. */
  status: string;
  checksum: string;
  loading: boolean;
  error: string | null;
  /** Los `files` salen del diff guardado al terminar una tarea, no del worktree vivo. */
  archived: boolean;
}

export const EMPTY_RUN_DIFF: RunDiffState = {
  files: [],
  status: '',
  checksum: '',
  loading: false,
  error: null,
  archived: false,
};

/**
 * Próximo estado tras un poll exitoso.
 *
 * Mismo checksum que el poll anterior: devuelve el mismo objeto de `current`
 * para que React descarte el render entero. Sin esto, cada poll (cada 2s)
 * reconstruía `files` desde cero y DiffPane recreaba todas sus filas mientras
 * la persona intentaba escribir al lado.
 */
function nextDiffState(current: RunDiffState, wire: DiffWire): RunDiffState {
  if (!current.loading && !current.error && current.checksum === wire.checksum) {
    return current;
  }
  return {
    files: parseUnifiedDiff(wire.diff),
    status: wire.status,
    checksum: wire.checksum,
    loading: false,
    error: null,
    archived: false,
  };
}

/**
 * Diff del worktree de una ejecución.
 *
 * `live` es "la ejecución sigue trabajando": mientras sea true se repregunta
 * cada 2 s, igual que el poll del kernel. Terminada la ejecución el diff ya no
 * cambia, así que se pide una sola vez y se deja de molestar al host.
 */
export function useRunDiff(
  runId: string | null,
  options: {
    live: boolean;
    /**
     * El último artefacto `code-diff` de la corrida. Al cerrarse, su worktree se
     * borra y `/diff` responde 409: con la corrida terminada se muestra éste.
     */
    fallbackArtifactId?: string | null;
  },
): RunDiffState {
  const { live, fallbackArtifactId = null } = options;
  const [state, setState] = useState<RunDiffState>(EMPTY_RUN_DIFF);
  // Último runId con el que corrió el efecto. Vive en un ref (no en las deps
  // del efecto) a propósito: `live` también dispara una re-ejecución del
  // efecto (cambia de intervalo a pedido único cuando el run termina) y esa
  // re-ejecución NO es un cambio de ejecución. Comparar contra este ref deja
  // gatear el reset por "cambió el run", no por "el efecto volvió a correr".
  const prevRunIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!runId) {
      prevRunIdRef.current = null;
      setState(EMPTY_RUN_DIFF);
      return;
    }
    let cancelled = false;
    const isNewRun = prevRunIdRef.current !== runId;
    prevRunIdRef.current = runId;
    // Nuevo run: no conservar los `files` del run anterior — ni durante la
    // carga ni si el primer pedido falla. Esta ventana ES la revisión que
    // habilita integrar, así que mostrar el diff del run equivocado (aunque
    // sea con loading o con un error de OTRO run al lado) no puede pasar.
    // Si en cambio es el mismo run (p. ej. `live` pasó a false porque la
    // ejecución terminó), no hay que tocar el estado: ya tiene los archivos
    // correctos y resetearlo produce el parpadeo a vacío que este hook existe
    // para evitar.
    if (isNewRun) {
      setState({ ...EMPTY_RUN_DIFF, loading: true });
    }

    const load = async () => {
      try {
        const wire = await fetchJson<DiffWire>(
          `${AGENT_KERNEL_BASE}/coding-runs/${runId}/diff`,
          { cache: 'no-store', fallbackError: 'No se pudo leer el diff del worktree.' },
        );
        if (cancelled) return;
        // Leer no es revisar: lo marca la persona en Cambios ("Marcar como revisado").
        setState((current) => nextDiffState(current, wire));
      } catch (cause) {
        if (cancelled) return;
        // Corrida cerrada: el diff que se guardó al terminar la tarea. Es de
        // lectura: ya no es lo que se integraría.
        const archived = !live && fallbackArtifactId ? await loadArchived(fallbackArtifactId) : null;
        if (cancelled) return;
        if (archived) {
          setState({ ...EMPTY_RUN_DIFF, files: archived, archived: true });
          return;
        }
        // Se muestra: una ventana vacía por un 409 es indistinguible de "no
        // hay cambios", y eso ya escondió bugs en este repo.
        setState((current) => ({
          ...current,
          loading: false,
          error: messageOf(cause),
        }));
      }
    };

    void load();
    if (!live) return () => { cancelled = true; };
    const timer = window.setInterval(() => void load(), DIFF_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [live, runId, fallbackArtifactId]);

  return state;
}

/** El diff guardado de un artefacto `code-diff`; `null` si no se pudo leer. */
async function loadArchived(artifactId: string): Promise<DiffFile[] | null> {
  try {
    const payload = await fetchJson<{ content: string | null }>(
      `${AGENT_KERNEL_BASE}/artifacts/${artifactId}/content`,
      { cache: 'no-store' },
    );
    return payload.content ? parseUnifiedDiff(payload.content) : null;
  } catch (cause) {
    // Sin el guardado tampoco: queda el error del diff vivo, que es el que se muestra.
    logger.warn('No se pudo leer el diff guardado:', cause);
    return null;
  }
}
