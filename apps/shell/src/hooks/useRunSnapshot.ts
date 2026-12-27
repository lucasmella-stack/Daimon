import { useEffect, useState } from 'react';
import type { AgentRunSummary } from '@daimon/core';

import { fetchJson } from '../app/http.js';
import { isFinished } from '../app/runStatus.js';
import { AGENT_KERNEL_BASE, EMPTY_SNAPSHOT, snapshotFromWire, type RunSnapshot, type RunSnapshotWire } from './useAgentKernel';

const POLL_MS = 2000;

/**
 * La foto de una corrida (tareas, artefactos, permisos) para un chat que no es
 * el activo: el lado derecho de la vista dividida. Mientras la corrida trabaja
 * se repregunta cada 2 s, como el sondeo del kernel; terminada, una sola vez
 * (y otra más cada 2 s si esa falló).
 */
export function useRunSnapshot(run: AgentRunSummary | null): RunSnapshot {
  const [snapshot, setSnapshot] = useState<RunSnapshot>(EMPTY_SNAPSHOT);
  const runId = run?.id ?? null;
  const finished = run ? isFinished(run.status) : false;

  useEffect(() => {
    if (!runId) {
      setSnapshot(EMPTY_SNAPSHOT);
      return;
    }
    let cancelled = false;
    let retry: number | undefined;
    const load = async () => {
      try {
        const detail = await fetchJson<RunSnapshotWire>(`${AGENT_KERNEL_BASE}/runs/${runId}`);
        if (!cancelled) setSnapshot(snapshotFromWire(detail, runId, finished));
      } catch (cause) {
        // Viva, el próximo sondeo lo reintenta; terminada no hay sondeo, así que se
        // reintenta acá. Una foto vieja no queda en pantalla.
        console.warn('No se pudo leer la corrida del otro chat:', cause);
        if (cancelled) return;
        setSnapshot(EMPTY_SNAPSHOT);
        if (finished) retry = window.setTimeout(() => void load(), POLL_MS);
      }
    };
    void load();
    const timer = finished ? undefined : window.setInterval(() => void load(), POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.clearTimeout(retry);
    };
  }, [runId, finished]);

  return snapshot;
}
