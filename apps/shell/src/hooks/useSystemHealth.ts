import { useEffect, useState } from "react";
// La forma y la cadencia viven en el core: el Cerebro del teléfono las usa igual.
import { SYSTEM_HEALTH_POLL_MS, type SystemHealth } from "@daimon/core";

import { fetchJson } from "../app/http.js";
import { LOCAL_HOST_BASE_URL } from "../voice/endpoints.js";
import { messageOf } from "../app/errorText";

export type { SystemHealth } from "@daimon/core";
export { SYSTEM_HEALTH_POLL_MS } from "@daimon/core";

export interface SystemHealthState {
  data: SystemHealth | null;
  /** El último error al consultar; se limpia con la próxima respuesta buena. */
  error: string | null;
}

export const SYSTEM_HEALTH_URL = `${LOCAL_HOST_BASE_URL}/v1/system/health`;

/**
 * CPU, RAM y GPU en vivo, cada 5 s mientras el componente que lo pide está
 * montado y la ventana se ve. Con la ventana oculta no consulta (y corta la
 * consulta en vuelo); al volver pide una foto nueva enseguida. Al desmontar,
 * aborta.
 */
export function useSystemHealth(): SystemHealthState {
  const [state, setState] = useState<SystemHealthState>({ data: null, error: null });

  useEffect(() => {
    let controller: AbortController | null = null;
    let timer: number | null = null;

    const load = async () => {
      // La anterior todavía no volvió (la PC cargada): se la espera.
      if (controller) return;
      const current = new AbortController();
      controller = current;
      try {
        const data = await fetchJson<SystemHealth>(SYSTEM_HEALTH_URL, { signal: current.signal });
        if (!current.signal.aborted) setState({ data, error: null });
      } catch (cause) {
        // Abortada a propósito (se ocultó la ventana o se desmontó): no es un error.
        if (current.signal.aborted) return;
        const message = messageOf(cause);
        setState((previous) => ({ data: previous.data, error: message }));
      } finally {
        if (controller === current) controller = null;
      }
    };

    const start = () => {
      if (timer !== null) return;
      void load();
      timer = window.setInterval(() => void load(), SYSTEM_HEALTH_POLL_MS);
    };
    const stop = () => {
      if (timer !== null) window.clearInterval(timer);
      timer = null;
      controller?.abort();
      controller = null;
    };
    const onVisibility = () => (document.visibilityState === "hidden" ? stop() : start());

    if (document.visibilityState !== "hidden") start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      stop();
    };
  }, []);

  return state;
}
