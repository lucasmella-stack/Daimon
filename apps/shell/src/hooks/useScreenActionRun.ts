import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';

import { confirmComputerRun, stopComputerRun, subscribeComputerRun, type ComputerRunEvent } from '../app/computerRuns';
import { logger } from '../app/logger';
import { showMs } from '../components/bubble/dialogText';

/** Lo que queda a la vista lo último que dijo al terminar, antes de que la pantallita se achique. */
export const FINAL_LINE_MS = 8_000;
/** La pausa mínima del globo entre páginas (la de `DialogBubble`). */
const BUBBLE_MIN_PAUSE_MS = 3_000;

/**
 * Cuánto se queda lo último que dijo: lo que el globo tarda en mostrar todas sus páginas, y nunca
 * menos que `FINAL_LINE_MS`. Con 8 s fijos, una respuesta de tres páginas se borraba a medias (18/12).
 */
export function finalLineMs(text: string): number {
  return Math.max(FINAL_LINE_MS, showMs(text, BUBBLE_MIN_PAUSE_MS));
}

export interface ScreenActionRun {
  /** Hay una corrida en curso (la cruz la corta en vez de guardar a Daimon). */
  active: boolean;
  /** Lo último que contó: el plan, el paso, la pregunta o el final. */
  line: string | null;
  /** Espera un Sí o un No. */
  confirming: boolean;
  /** El modelo de nube al que fue la imagen de la pantalla, o null si se miró en local. */
  cloud: string | null;
  answer: (ok: boolean) => Promise<void>;
  stop: () => Promise<void>;
}

/**
 * La pantallita sigue la corrida que arrancó la app (`useScreenAction` le pasa el número por
 * `daimon-screen-action`): cuenta en su globo lo que Daimon hace, pregunta Sí/No cuando hace
 * falta, y la cruz la corta. El trabajo vive en el host: esta ventana sólo mira.
 */
export function useScreenActionRun(): ScreenActionRun {
  const [runId, setRunId] = useState<string | null>(null);
  const [active, setActive] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [cloud, setCloud] = useState<string | null>(null);
  const current = useRef<string | null>(null);

  useEffect(() => {
    const off = listen<{ runId: string }>('daimon-screen-action', (event) => setRunId(event.payload.runId));
    return () => {
      void off.then((unlisten) => unlisten()).catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (!runId) return;
    current.current = runId;
    setActive(true);
    setLine(null);
    setConfirming(false);
    setCloud(null);
    const controller = new AbortController();
    let fade: number | null = null;
    const finish = (text: string) => {
      setLine(text);
      setActive(false);
      fade = window.setTimeout(() => setLine(null), finalLineMs(text));
    };
    const onEvent = (event: ComputerRunEvent) => {
      // El aviso de nube va al indicador, no al globo: no pisa lo que está contando.
      if (event.kind === 'cloud') {
        setCloud(event.model || 'nube');
        return;
      }
      setConfirming(event.kind === 'confirm');
      if (event.kind === 'done' || event.kind === 'error') finish(event.text);
      else setLine(event.text);
    };
    subscribeComputerRun(runId, onEvent, controller.signal).catch((cause: unknown) => {
      if (controller.signal.aborted) return;
      logger.warn('No se pudo seguir la corrida de computadora', cause);
      // Sin el hilo la cruz ya no la cortaría: no se la deja andando sola en el host.
      void stopComputerRun(runId).catch((stopCause: unknown) => logger.warn('No se pudo cortar', stopCause));
      finish('Perdí el hilo de lo que estaba haciendo: lo paré.');
    });
    return () => {
      controller.abort();
      if (fade !== null) window.clearTimeout(fade);
    };
  }, [runId]);

  const answer = useCallback(async (ok: boolean) => {
    if (!current.current) return;
    setConfirming(false);
    await confirmComputerRun(current.current, ok).catch((cause: unknown) => logger.warn('No llegó la respuesta', cause));
  }, []);

  const stop = useCallback(async () => {
    if (!current.current) return;
    await stopComputerRun(current.current).catch((cause: unknown) => logger.warn('No se pudo cortar', cause));
  }, []);

  return { active, line, confirming, cloud, answer, stop };
}
