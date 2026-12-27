import { useEffect, useRef, useState } from "react";
import { IconX, IconDeviceDesktop, IconPlayerStop } from "@tabler/icons-react";

import { hablationxClient } from "../../app/hablationx";
import { useCompanionActLevel } from "../../app/companion";
import { useEyeStyleSetting } from "../../hooks/useEyeStyleSetting";
import { useHablationxChat, type ChatLine, type HablationxChatClient } from "../../hooks/useHablationxChat";
import { EYE_STYLE_PALETTES } from "../avatar/eyes";
import { usePanelGoal, type PanelGoal } from "./panelGoal";

/** Cada cuánto se pide la pantalla que ve Daimon mientras la sesión está abierta. */
const FRAME_POLL_MS = 600;

const LINE_STYLE: Record<ChatLine["kind"], string> = {
  user: "text-ink-soft",
  daimon: "text-ink",
  action: "text-ink-faint",
  error: "text-amber-200",
};

/**
 * Daimon usa la computadora (modo «compu» del chat) con Hablationx: ve la pantalla por el portal, actúa con
 * las manos reales y dibuja su cursor. Lo que se escribe en el input del chat le llega como pedido.
 */
export function ComputerPanel({
  onClose,
  goal: request,
  client = hablationxClient,
  onLine,
  model,
}: {
  onClose: () => void;
  goal?: PanelGoal;
  client?: HablationxChatClient;
  /** Con la charla al lado, lo que dice Daimon va ahí y no a un registro abajo del panel. */
  onLine?: (kind: "daimon" | "error", text: string) => void;
  /** El modelo elegido en el chat (`modelRefFor`): maneja la compu en vez de la vista configurada. */
  model?: string;
}) {
  const eyeStyle = useEyeStyleSetting();
  const hx = useHablationxChat(EYE_STYLE_PALETTES[eyeStyle].glow, useCompanionActLevel(), client, model);
  const [frameSrc, setFrameSrc] = useState<string | null>(null);
  const objectUrl = useRef<string | null>(null);
  const logEnd = useRef<HTMLDivElement | null>(null);

  usePanelGoal(request, "computer", false, (text) => void hx.send(text));

  // La pantalla que ve Daimon, mientras la sesión está abierta.
  useEffect(() => {
    const id = hx.sessionId;
    if (!id) return;
    let alive = true;
    let count = 0;
    const tick = async () => {
      try {
        const blob = await client.frame(id, ++count);
        if (!alive) return;
        const next = URL.createObjectURL(blob);
        if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
        objectUrl.current = next;
        setFrameSrc(next);
      } catch {
        // Todavía no hay cuadro (el portal está arrancando): el próximo tick vuelve a pedir.
      }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), FRAME_POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [client, hx.sessionId]);

  useEffect(
    () => () => {
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    },
    [],
  );

  useEffect(() => {
    logEnd.current?.scrollIntoView?.({ block: "end" });
  }, [hx.lines.length]);

  // Cada línea una sola vez, por su id: el registro se recorta y no sirve contar.
  const told = useRef(new Set<string | number>());
  useEffect(() => {
    if (!onLine) return;
    for (const line of hx.lines) {
      if (told.current.has(line.id)) continue;
      told.current.add(line.id);
      // El pedido ya lo puso la charla; las acciones se ven en la pantalla.
      if (line.kind === "daimon" || line.kind === "error") onLine(line.kind, line.text);
    }
  }, [hx.lines, onLine]);

  const status = hx.starting
    ? "Abriendo la pantalla…"
    : hx.active
      ? "Daimon está usando la compu."
      : "Escribile abajo qué querés que haga en la compu.";

  return (
    <div className="flex h-full w-full min-w-0 flex-col overflow-hidden border-l border-edge bg-surface-raised">
      <div className="flex items-center gap-2 border-b border-edge px-3 py-2">
        <span className="text-ink-faint">
          <IconDeviceDesktop size={15} />
        </span>
        <span className="flex-1 text-xs font-medium text-ink-soft">Daimon usa la computadora</span>
        {hx.active && (
          <button
            type="button"
            onClick={() => void hx.stop()}
            title="Detener"
            className="flex items-center gap-1 rounded-lg bg-red-500/90 px-2 py-1 text-xs font-medium text-white transition hover:bg-red-500"
          >
            <IconPlayerStop size={13} /> Detener
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          title="Cerrar"
          className="rounded-lg p-1.5 text-ink-faint transition hover:bg-field hover:text-ink-soft"
        >
          <IconX size={14} />
        </button>
      </div>

      <div className="relative min-h-0 flex-1 overflow-auto bg-surface">
        {hx.active && frameSrc ? (
          <img src={frameSrc} alt="La pantalla que ve Daimon" className="block w-full object-top" />
        ) : (
          <div className="flex h-full items-center justify-center px-6 text-center text-xs text-ink-muted">{status}</div>
        )}
      </div>

      {hx.confirm && (
        <div className="border-t border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs text-amber-100" role="alert">
          Daimon quiere: <b>{hx.confirm.text}</b>. ¿Lo hago?
          <div className="mt-1.5 flex gap-2">
            <button
              type="button"
              onClick={() => void hx.answer(true)}
              className="rounded-lg bg-amber-500/90 px-2.5 py-1 font-medium text-white transition hover:bg-amber-500"
            >
              Sí
            </button>
            <button
              type="button"
              onClick={() => void hx.answer(false)}
              className="rounded-lg border border-edge px-2.5 py-1 text-ink-soft transition hover:bg-field"
            >
              No
            </button>
          </div>
        </div>
      )}

      {onLine ? (
        <p className="border-t border-edge px-3 py-1.5 text-2xs text-ink-faint">
          Para cortarlo: mové el mouse o tocá una tecla.
        </p>
      ) : (
        <div className="max-h-40 overflow-y-auto border-t border-edge px-3 py-2" role="log" aria-label="Lo que hace Daimon">
          {hx.lines.map((line) => (
            <p key={line.id} className={`text-xs leading-relaxed ${LINE_STYLE[line.kind]}`}>
              {line.kind === "user" ? `› ${line.text}` : line.text}
            </p>
          ))}
          <div ref={logEnd} />
          <p className="mt-1 text-2xs text-ink-faint">Para cortarlo: mové el mouse o tocá una tecla.</p>
        </div>
      )}
    </div>
  );
}
