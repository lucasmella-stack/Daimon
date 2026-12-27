import { useCallback, useEffect, useState } from "react";

import { logger } from "../app/logger";
import { activateWhisper, getWhisper, installWhisper, type WhisperState } from "../app/sensesApi";
import { messageOf } from "../app/errorText";

const POLL_MS = 1500;

export interface WhisperEngine {
  /** `null` hasta que el host contesta (o si no conoce el endpoint: ver `failed`). */
  state: WhisperState | null;
  failed: boolean;
  /** Por qué el host rechazó el último cambio; `null` si salió bien. */
  error: string | null;
  /** Bajando un modelo o reiniciando el servidor. */
  busy: boolean;
  /** Un clic: si está instalado lo activa; si falta, el host lo baja y lo activa al terminar. */
  choose: (model: string) => Promise<void>;
}

/**
 * El modelo de Whisper que escucha, contado por el host: cuál está elegido, cuál
 * anda de verdad y cuáles hay. Mientras baja o reinicia, vuelve a preguntar.
 */
export function useWhisperEngine(): WhisperEngine {
  const [state, setState] = useState<WhisperState | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setState(await getWhisper());
      setFailed(false);
    } catch (cause) {
      logger.warn("No se pudo leer el oído:", cause);
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const busy = Boolean(state && (state.restarting || state.models.some((model) => model.download?.state === "downloading")));
  useEffect(() => {
    if (!busy) return;
    const id = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(id);
  }, [busy, load]);

  const choose = useCallback(
    async (id: string) => {
      const model = state?.models.find((item) => item.id === id);
      if (!model) return;
      try {
        setState(await (model.installed ? activateWhisper(id) : installWhisper(id)));
        setError(null);
      } catch (cause) {
        // Con estado ya cargado `failed` no se ve: el motivo va en su propio aviso.
        logger.warn("No se pudo cambiar el oído:", cause);
        setError(messageOf(cause, "el host no respondió"));
        void load();
      }
    },
    [load, state],
  );

  return { state, failed, error, busy, choose };
}
