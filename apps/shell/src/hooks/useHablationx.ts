import { useCallback, useEffect, useRef, useState } from "react";
import type { CompanionActLevel, HablationxClient, HablationxEvent } from "@daimon/core";

import { hablationxClient } from "../app/hablationx";
import { logger } from "../app/logger";
import { streamMicrophone, type MicStream } from "../voice/hablationxMic";
import { cutWhenItArrives } from "./useHablationxChat";
import { messageOf } from "../app/errorText";

export interface HablationxDeps {
  client: Pick<HablationxClient, "create" | "events" | "audio" | "stop" | "confirm">;
  openMic: (onChunk: (pcmBase64: string) => void) => Promise<MicStream>;
}

const ERROR_VISIBLE_MS = 8_000;
/** Cuando el host cierra la sesión por algo que se rompió, que no parezca que dejó de escuchar. */
const CLOSED_BY_HOST: Record<string, string> = {
  source: "Se cortó la captura de la pantalla. Tocá el átomo para volver a abrir.",
  overlay: "Se cerró el cursor de Daimon. Tocá el átomo para volver a abrir.",
  replaced: "Abriste Hablationx en otro lado (el chat o el Equipo). Tocá el átomo para volver a abrir.",
};
/** Abrir la sesión suele tardar 1–2 s (el portal); si pasa de esto el host está trabado y el átomo se suelta. */
export const CREATE_TIMEOUT_MS = 20_000;

const DEFAULT_DEPS: HablationxDeps = { client: hablationxClient, openMic: streamMicrophone };

export interface HablationxControl {
  /** La sesión está abierta: el monitorcito se esconde y sólo queda el cursor de Daimon. */
  active: boolean;
  starting: boolean;
  /** Algo sensible espera un Sí o un No: el monitorcito vuelve sólo para preguntarlo. */
  confirm: { id: string | null; text: string } | null;
  error: string | null;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  answer: (ok: boolean) => Promise<void>;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Hablationx desde el acompañante (F2): el átomo abre la sesión con el color de ojos
 * del personaje y el nivel de actuar que eligió, y el micrófono queda abierto (manos libres). Se
 * cierra cuando el host la cierra (la persona movió el mouse, hizo clic o dijo «cortá») o si se
 * corta el canal de eventos: nunca queda la pantallita escondida sin sesión.
 */
export function useHablationx(
  accent: string,
  level: CompanionActLevel,
  deps: HablationxDeps = DEFAULT_DEPS,
): HablationxControl {
  const [active, setActive] = useState(false);
  const [starting, setStarting] = useState(false);
  const [confirm, setConfirm] = useState<HablationxControl["confirm"]>(null);
  const [error, setError] = useState<string | null>(null);
  const session = useRef<{ id: string; mic: MicStream | null; abort: AbortController } | null>(null);
  /** Sube al cortar o cerrar la pantallita: una sesión que el host abre después ya no tiene a nadie mirando. */
  const generation = useRef(0);

  const finish = useCallback(() => {
    const current = session.current;
    session.current = null;
    current?.mic?.stop();
    current?.abort.abort();
    setActive(false);
    setConfirm(null);
  }, []);

  const onEvent = useCallback(
    (event: HablationxEvent) => {
      if (event.kind === "confirm") {
        setConfirm({ id: event.id ?? null, text: event.description ?? event.text ?? "¿Lo hago?" });
      } else if (event.kind.startsWith("confirm.")) {
        setConfirm(null);
      } else if (event.kind === "limit") {
        // El tope de turnos no cierra la sesión (vuelve a escuchar): que se sepa por qué paró.
        setError(event.text ?? "Llegué al tope de pasos. Decime cómo sigo.");
      } else if (event.kind === "error" || event.kind === "model.error") {
        // El turno falló (el proveedor, la red): la sesión sigue, pero que no parezca que no escuchó.
        setError(event.text ?? "Hablationx tuvo un problema con ese pedido.");
      } else if (event.kind === "session.closed") {
        finish();
        // El host la cierra solo si se cortó la captura de pantalla (el portal de GNOME): que no parezca sordo.
        const why = typeof event.reason === "string" ? CLOSED_BY_HOST[event.reason] : undefined;
        if (why) setError(why);
      }
    },
    [finish],
  );

  const start = useCallback(async () => {
    if (session.current || starting) return;
    setStarting(true);
    setError(null);
    let id: string | null = null;
    const gen = generation.current;
    try {
      const created = deps.client.create({ accent, level, action_speed: "balanced" });
      try {
        ({ session_id: id } = await withTimeout(created, CREATE_TIMEOUT_MS, "Hablationx no contestó. Probá de nuevo."));
      } catch (err) {
        cutWhenItArrives(created, deps.client);
        throw err;
      }
      if (gen !== generation.current) {
        // Se cerró la pantallita (o se cortó) mientras abría: nadie mira esta sesión.
        await deps.client.stop(id).catch((err: unknown) => logger.warn("No se pudo cortar Hablationx.", err));
        return;
      }
      const opened = { id, mic: null as MicStream | null, abort: new AbortController() };
      session.current = opened;
      const sessionId = id;
      const mic = await deps.openMic((pcm) => {
        deps.client.audio(sessionId, pcm).catch((err: unknown) => logger.warn("Hablationx no recibió el audio.", err));
      });
      if (session.current !== opened) {
        // La pantallita se cerró mientras se pedía el permiso: el micrófono no queda grabando para nadie.
        mic.stop();
        return;
      }
      opened.mic = mic;
      setActive(true);
      void deps.client
        .events(sessionId, onEvent, opened.abort.signal)
        .catch((err: unknown) => logger.warn("Se cortó el canal de Hablationx.", err))
        .finally(() => {
          if (session.current !== opened) return;
          finish();
          // Avisarle al host: si no, la sesión seguía viva allá sin nadie que la viera (/optimus 17/12).
          void deps.client.stop(sessionId).catch((err: unknown) => logger.warn("No se pudo cortar Hablationx.", err));
        });
    } catch (err) {
      const message = messageOf(err, "No pude abrir Hablationx.");
      setError(message);
      if (id) await deps.client.stop(id).catch((err: unknown) => logger.warn("No se pudo cortar Hablationx.", err));
      finish();
    } finally {
      setStarting(false);
    }
  }, [accent, deps, finish, level, onEvent, starting]);

  const stop = useCallback(async () => {
    generation.current += 1;
    const id = session.current?.id;
    finish();
    if (id) await deps.client.stop(id).catch((err: unknown) => logger.warn("No se pudo cortar Hablationx.", err));
  }, [deps, finish]);

  const answer = useCallback(
    async (ok: boolean) => {
      const id = session.current?.id;
      const pending = confirm;
      setConfirm(null);
      if (!id || !pending) return;
      await deps.client
        .confirm(id, ok, pending.id ?? undefined)
        .catch((err: unknown) => logger.warn("La confirmación no llegó a Hablationx.", err));
    },
    [confirm, deps],
  );

  // El «no pude abrir» se lee y se va: la pantallita vuelve a su tamaño.
  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(() => setError(null), ERROR_VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [error]);

  // Si la pantallita se desmonta con la sesión abierta, se corta: no queda Daimon actuando a ciegas.
  useEffect(
    () => () => {
      generation.current += 1;
      const id = session.current?.id;
      finish();
      if (id) void deps.client.stop(id).catch((err: unknown) => logger.warn("No se pudo cortar Hablationx.", err));
    },
    [deps, finish],
  );

  return { active, starting, confirm, error, start, stop, answer };
}
