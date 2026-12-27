import { useEffect, useRef } from "react";
import { IconHandFinger, IconMicrophone } from "@tabler/icons-react";

import { DialogBubble, type DialogChoice } from "../bubble/DialogBubble.js";
import { EnterIcon } from "../icons/EnterIcon.js";

/**
 * El panel AL LADO de la pantallita: arriba el globo de diálogo, donde Daimon
 * piensa y después escribe la respuesta como en los juegos; abajo el input, que
 * queda siempre a mano para seguir la charla.
 */
export function ScreenChatPanel({
  draft,
  answer,
  waiting,
  dictating,
  onDraftChange,
  onSubmit,
  onDictate,
  onPoint,
  onSpeak,
  choices,
  ownWindow = true,
}: {
  draft: string;
  answer: string | null;
  waiting: boolean;
  dictating: boolean;
  onDraftChange: (value: string) => void;
  onSubmit: () => void;
  onDictate: () => void;
  /** Marcar algo de la pantalla sin salir de la caja. Sin esto, el botón no se dibuja. */
  onPoint?: () => void;
  /** Mientras el globo escribe, cuánto mover los ojos del monitor (ver DialogBubble). */
  onSpeak?: (amplitude: number | null) => void;
  /** Opciones dentro del globo («Ir a …», en Argos). */
  choices?: DialogChoice[];
  /** La ventana es sólo de Daimon. Dentro de la app, volver a ella no le saca el cursor a lo que estabas escribiendo. */
  ownWindow?: boolean;
}) {
  // El cursor en la caja sin tener que hacerle clic: al pedir escribirle de nuevo con la caja
  // ya abierta (el atajo), y cuando la ventana recibe el teclado.
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!ownWindow) return;
    const focus = () => field.current?.focus();
    window.addEventListener("daimon-screen-write", focus);
    window.addEventListener("focus", focus);
    return () => {
      window.removeEventListener("daimon-screen-write", focus);
      window.removeEventListener("focus", focus);
    };
  }, [ownWindow]);

  return (
    <div className="flex h-full flex-1 flex-col justify-center gap-2 pr-4">
      {(waiting || answer) && <DialogBubble key={answer ?? "pensando"} text={answer} thinking={waiting} onSpeak={onSpeak} choices={choices} />}
      {/* El input es una PÍLDORA, con los mismos íconos que el composer de la app:
          micrófono mientras está vacío, enviar recién cuando hay algo que decir. */}
      <form
        className="flex w-full items-center gap-2 rounded-full border border-composer-border bg-composer/95 px-3 py-2 shadow-[0_16px_48px_rgba(0,0,0,0.4)] backdrop-blur-xl"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <input
          ref={field}
          autoFocus
          value={draft}
          onChange={(event) => onDraftChange(event.target.value)}
          placeholder="Escribile a Daimon…"
          className="min-w-0 flex-1 bg-transparent px-1 text-sm text-ink-soft outline-none placeholder:text-ink-faint"
        />
        {/* El mismo dedo que el botón de señalar: marcar algo de la pantalla para preguntarle,
            con la caja abierta y aunque ya haya algo escrito. */}
        {onPoint && (
          <button
            type="button"
            onClick={onPoint}
            aria-label="Marcar algo de la pantalla"
            title="Marcar algo de la pantalla"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-ink-muted transition hover:bg-edge hover:text-ink-soft"
          >
            <IconHandFinger size={18} stroke={1.75} />
          </button>
        )}
        {/* Dictando, el botón para cortar se queda aunque ya haya texto: antes se volvía «Enviar» con
            la primera palabra y no había cómo parar el micrófono. */}
        {draft.trim() && !dictating ? (
          <button
            type="submit"
            aria-label="Enviar a Daimon"
            title="Enviar"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg eye-key transition hover:opacity-85"
          >
            <EnterIcon size={17} />
          </button>
        ) : (
          <button
            type="button"
            onClick={onDictate}
            aria-label={dictating ? "Dejar de dictar" : "Dictar mensaje"}
            title={dictating ? "Escuchando… tocá para parar" : "Dictar mensaje"}
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition ${
              dictating
                ? "animate-pulse bg-rose-500/25 text-rose-200 ring-2 ring-rose-400/60"
                : "text-ink-muted hover:bg-edge hover:text-ink-soft"
            }`}
          >
            <IconMicrophone size={19} stroke={1.75} />
          </button>
        )}
      </form>
    </div>
  );
}
