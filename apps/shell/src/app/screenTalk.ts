/**
 * Mantener para hablar (Alt+Z) en la app de escritorio: graba la pantallita, no la ventana
 * principal.
 *
 * Con Daimon afuera la principal está oculta, y WebKitGTK no le entrega el micrófono a una
 * ventana oculta: el pedido quedaba frenado hasta que se tocaba Daimon (medido el 17/10:
 * 39 s; el mismo pedido desde la pantallita, que está a la vista, 32 ms). Así que la
 * principal, que sigue recibiendo la tecla (`usePushToTalk`), le pide a la pantallita que
 * grabe, y la pantallita le devuelve el texto al soltar.
 */

import { logger } from "./logger";
import { keepNearestVoice } from "../voice/transcriptFilters";

/** La principal → la pantallita: apretaron (`start`) o soltaron (`stop`) la tecla. */
export const SCREEN_TALK = "daimon-screen-talk";
/** La pantallita → la principal: todo lo que se dijo en esa pulsación. */
export const SCREEN_TALK_SAID = "daimon-screen-talk-said";
/** Si la pantallita no contesta (cerrada, colgada), la principal no espera para siempre. */
const SAID_TIMEOUT_MS = 30_000;

interface TalkMessage {
  phase: "start" | "stop";
  id: number;
}

interface SaidMessage {
  id: number;
  text: string;
}

/** Los eventos entre ventanas (Tauri en la app; un doble en los tests). */
export interface TalkBus {
  emit: (event: string, payload: unknown) => void;
  listen: <T>(event: string, listener: (payload: T) => void) => () => void;
}

/** Lo que la pantallita necesita de Whisper (`WhisperSTT`). */
export interface TalkStt {
  start: () => Promise<boolean>;
  stop: () => Promise<void>;
}

/** El lado de la pantallita: abre su micrófono mientras dura la tecla. */
export function createScreenTalk({
  bus,
  createStt,
  prepare,
  onListening,
  onPress,
  onError,
}: {
  bus: TalkBus;
  createStt: (callbacks: {
    onTranscript: (text: string, meta?: { levelDb: number }) => void;
    onAmplitude?: (amplitude: number) => void;
    onError?: (message: string) => void;
  }) => TalkStt;
  /** Lo que hace falta antes de grabar (qué Whisper está elegido). */
  prepare: () => Promise<void>;
  /** Para que la carita muestre que escucha. */
  onListening?: (listening: boolean, amplitude: number) => void;
  /**
   * La estela (spec 2026-10-18): se prende al apretar, y lo dibujado se manda antes que lo
   * dicho, para que vaya con ese mensaje. Si falla, hablar sigue andando.
   */
  onPress?: { start: () => void; beforeSaid: () => Promise<void> };
  /** El micrófono no anduvo: el motivo, para que la pantallita lo diga. */
  onError?: (message: string) => void;
}) {
  let current: {
    id: number;
    stt: TalkStt;
    parts: Array<{ text: string; levelDb?: number }>;
    starting: Promise<boolean>;
  } | null = null;

  const start = async (id: number): Promise<void> => {
    if (current) return;
    const parts: Array<{ text: string; levelDb?: number }> = [];
    const stt = createStt({
      onTranscript: (text, meta) => parts.push({ text, levelDb: meta?.levelDb }),
      onAmplitude: (amplitude) => onListening?.(true, amplitude),
      onError: (message) => {
        logger.warn("Alt+Z: el micrófono de la pantallita no anduvo:", message);
        onError?.(message);
      },
    });
    const starting = prepare().then(() => stt.start());
    current = { id, stt, parts, starting };
    onListening?.(true, 0);
    try {
      onPress?.start();
    } catch (cause) {
      // Sin estela se habla igual.
      logger.warn("Alt+Z: no se pudo prender la estela:", cause);
    }
    await starting.catch(() => false);
  };

  const stop = async (id: number): Promise<void> => {
    const press = current;
    if (!press || press.id !== id) {
      bus.emit(SCREEN_TALK_SAID, { id, text: "" } satisfies SaidMessage);
      return;
    }
    current = null;
    await press.starting.catch(() => false);
    // Lo que quedaba por transcribir llega por `onTranscript` antes de que esto se cumpla.
    await press.stt.stop();
    onListening?.(false, 0);
    // Sólo lo que le dijeron de cerca: el micrófono también agarra la habitación.
    const said = keepNearestVoice(press.parts).join(" ").trim();
    // Si lo dibujado no sale, lo dicho sale igual.
    await Promise.resolve()
      .then(() => onPress?.beforeSaid())
      .catch((cause: unknown) => logger.warn("Alt+Z: lo dibujado no salió:", cause));
    bus.emit(SCREEN_TALK_SAID, { id, text: said } satisfies SaidMessage);
  };

  /** Escucha a la principal. Devuelve cómo dejar de escucharla. */
  const attach = () =>
    bus.listen<TalkMessage>(SCREEN_TALK, (message) => {
      if (message.phase === "start") void start(message.id);
      else void stop(message.id);
    });

  return { start, stop, attach };
}

/** El lado de la principal: le pide a la pantallita que grabe (`usePushToTalk` con `remote`). */
export function screenTalkRemote(bus: TalkBus, timeoutMs = SAID_TIMEOUT_MS) {
  let id = 0;
  return {
    start: () => {
      id += 1;
      bus.emit(SCREEN_TALK, { phase: "start", id } satisfies TalkMessage);
    },
    stop: () =>
      new Promise<string>((resolve) => {
        const press = id;
        let done = false;
        const finish = (text: string) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          off();
          resolve(text);
        };
        const off = bus.listen<SaidMessage>(SCREEN_TALK_SAID, (message) => {
          if (message.id === press) finish(message.text);
        });
        const timer = setTimeout(() => finish(""), timeoutMs);
        bus.emit(SCREEN_TALK, { phase: "stop", id: press } satisfies TalkMessage);
      }),
  };
}
