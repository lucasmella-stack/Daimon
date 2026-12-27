/**
 * Hablationx desde el chat (modo «compu»): lo que se escribe en el input va a una sesión de Hablationx,
 * la misma que abre el átomo, pero sin micrófono. Reemplaza al agente viejo, que no veía la pantalla en
 * Wayland y sólo leía los controles de la ventana del frente, que era Daimon («buscá en
 * internet» terminaba queriendo tocar el menú de Daimon).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { HablationxClient, HablationxEvent, HablationxLevel } from "@daimon/core";

import { hablationxClient } from "../app/hablationx";
import { logger } from "../app/logger";
import { messageOf } from "../app/errorText";

export type HablationxChatClient = Pick<HablationxClient, "create" | "events" | "say" | "stop" | "confirm" | "frame">;

export interface ChatLine {
  id: number;
  kind: "user" | "daimon" | "action" | "error";
  text: string;
}

export interface HablationxChatControl {
  /** Hay una sesión abierta (Daimon ve la pantalla y puede actuar). */
  active: boolean;
  starting: boolean;
  sessionId: string | null;
  lines: ChatLine[];
  confirm: { id: string | null; text: string } | null;
  send: (text: string) => Promise<void>;
  stop: () => Promise<void>;
  answer: (ok: boolean) => Promise<void>;
}

/** Abrir la sesión suele tardar 1–2 s (el portal de GNOME); si pasa de esto el host está trabado. */
export const CHAT_CREATE_TIMEOUT_MS = 20_000;
const MAX_LINES = 60;
/** Herramientas que sólo hablan (las mismas que filtra `hablationx/follow.py` en el host). */
const TALK_TOOLS = new Set(["say", "ask", "done"]);

/** Por qué se cerró, dicho para la persona. Una sesión cerrada se vuelve a abrir con el próximo pedido. */
export const CLOSED_LINES: Record<string, string> = {
  user: "Cortaste vos (tocaste el mouse o el teclado). Escribí otro pedido para seguir.",
  source: "Se cortó la captura de la pantalla. Escribí otro pedido para volver a abrirla.",
  overlay: "Se cerró el cursor de Daimon. Escribí otro pedido para volver a abrirlo.",
  limit: "Llegué al tope de pasos de esta sesión. Escribí otro pedido para seguir.",
  replaced: "Abriste Hablationx en otro lado (el átomo o el Equipo) y esta sesión se cerró. Escribí otro pedido para retomarla.",
};

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** El host abrió (tarde) una sesión que ya nadie espera: se corta para que no quede actuando sola. */
export function cutWhenItArrives(
  created: Promise<{ session_id: string }>,
  client: Pick<HablationxClient, "stop">,
): void {
  created.then(
    ({ session_id }) =>
      void client.stop(session_id).catch((err: unknown) => logger.warn("No se pudo cortar la sesión que abrió tarde.", err)),
    (err: unknown) => logger.warn("Hablationx no abrió la sesión.", err),
  );
}

export function useHablationxChat(
  accent: string,
  level: HablationxLevel,
  client: HablationxChatClient = hablationxClient,
  model?: string,
): HablationxChatControl {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [confirm, setConfirm] = useState<HablationxChatControl["confirm"]>(null);
  const session = useRef<{ id: string; abort: AbortController } | null>(null);
  const opening = useRef<Promise<string> | null>(null);
  /** Sube al cerrar el panel: una sesión que el host abre después ya no tiene a nadie mirando. */
  const generation = useRef(0);
  const nextLine = useRef(0);

  const push = useCallback((kind: ChatLine["kind"], text: string) => {
    const clean = text.trim();
    if (!clean) return;
    nextLine.current += 1;
    const line = { id: nextLine.current, kind, text: clean };
    setLines((prev) => [...prev, line].slice(-MAX_LINES));
  }, []);

  const finish = useCallback(() => {
    session.current?.abort.abort();
    session.current = null;
    setSessionId(null);
    setConfirm(null);
  }, []);

  const onEvent = useCallback(
    (event: HablationxEvent) => {
      switch (event.kind) {
        case "said":
        case "ask":
        case "done":
          push("daimon", event.text ?? "");
          break;
        case "action.start":
          // Decir, preguntar y terminar ya llegan como lo que dice: no se cuentan dos veces.
          if (!TALK_TOOLS.has(String(event.tool ?? ""))) push("action", event.description ?? "");
          break;
        case "error":
        case "model.error":
          push("error", event.text ?? "Hablationx tuvo un problema con ese pedido.");
          break;
        case "limit":
          // El tope de turnos no cierra la sesión: vuelve a escuchar. Que se sepa por qué paró.
          push("daimon", event.text ?? "Llegué al tope de pasos. Escribime cómo sigo.");
          break;
        case "confirm":
          setConfirm({ id: event.id ?? null, text: event.description ?? event.text ?? "¿Lo hago?" });
          break;
        case "session.closed": {
          finish();
          const why = typeof event.reason === "string" ? CLOSED_LINES[event.reason] : undefined;
          if (why) push("error", why);
          break;
        }
        default:
          if (event.kind.startsWith("confirm.")) setConfirm(null);
      }
    },
    [finish, push],
  );

  const open = useCallback(async (): Promise<string> => {
    if (session.current) return session.current.id;
    if (opening.current) return opening.current;
    const pending = (async () => {
      setStarting(true);
      let id: string | null = null;
      const gen = generation.current;
      try {
        const created = client.create({ accent, level, action_speed: "balanced", ...(model ? { model } : {}) });
        try {
          ({ session_id: id } = await withTimeout(created, CHAT_CREATE_TIMEOUT_MS, "Hablationx no contestó. Probá de nuevo."));
        } catch (err) {
          cutWhenItArrives(created, client);
          throw err;
        }
        if (gen !== generation.current) throw new Error("Se cerró el panel antes de que abriera la pantalla.");
        const opened = { id, abort: new AbortController() };
        session.current = opened;
        setSessionId(id);
        const sessionId = id;
        void client
          .events(sessionId, onEvent, opened.abort.signal)
          .catch((err: unknown) => logger.warn("Se cortó el canal de Hablationx.", err))
          .finally(() => {
            if (session.current !== opened) return;
            finish();
            // Si el canal se cae, la sesión no queda viva en el host sin nadie que la vea.
            void client.stop(sessionId).catch((err: unknown) => logger.warn("No se pudo cortar Hablationx.", err));
          });
        return id;
      } catch (err) {
        if (id) await client.stop(id).catch((err: unknown) => logger.warn("No se pudo cortar Hablationx.", err));
        throw err;
      } finally {
        setStarting(false);
        opening.current = null;
      }
    })();
    opening.current = pending;
    return pending;
  }, [accent, client, finish, level, onEvent, model]);

  const send = useCallback(
    async (text: string) => {
      const goal = text.trim();
      if (!goal) return;
      push("user", goal);
      try {
        const id = await open();
        await client.say(id, goal);
      } catch (err) {
        push("error", messageOf(err, "No pude abrir Hablationx."));
      }
    },
    [client, open, push],
  );

  const stop = useCallback(async () => {
    generation.current += 1;
    const id = session.current?.id;
    finish();
    if (id) await client.stop(id).catch((err: unknown) => logger.warn("No se pudo cortar Hablationx.", err));
  }, [client, finish]);

  const answer = useCallback(
    async (ok: boolean) => {
      const id = session.current?.id;
      const pending = confirm;
      setConfirm(null);
      if (!id || !pending) return;
      await client.confirm(id, ok, pending.id ?? undefined).catch((err: unknown) => {
        logger.warn("La confirmación no llegó a Hablationx.", err);
        push("error", "Tu respuesta no llegó a Daimon. Probá de nuevo.");
        // Si la sesión sigue, la pregunta vuelve: el host todavía espera el Sí o el No.
        if (session.current?.id === id) setConfirm(pending);
      });
    },
    [client, confirm, push],
  );

  // Cerrar el panel corta la sesión: Daimon no sigue actuando sin que nadie lo vea.
  useEffect(
    () => () => {
      generation.current += 1;
      const id = session.current?.id;
      session.current?.abort.abort();
      session.current = null;
      if (id) void client.stop(id).catch((err: unknown) => logger.warn("No se pudo cortar Hablationx.", err));
    },
    [client],
  );

  return { active: sessionId !== null, starting, sessionId, lines, confirm, send, stop, answer };
}
