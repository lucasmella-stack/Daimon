import { useEffect } from "react";
import { IconX } from "@tabler/icons-react";

import type { HelpCorner } from "../../app/settingsTypes";
import { useDialogVoice } from "../../hooks/useDialogVoice";
import { useHelpOpen } from "../../hooks/useHelpOpen";
import { dismissObserver, observe, openIdea, useObserver } from "../../hooks/useObserver";
import { CrtMonitor } from "../bubble/CrtMonitor";
import { PRESENCE_MONITOR_SIZE } from "../bubble/presence";
import { DialogBubble } from "../bubble/DialogBubble";

const THINKING = "Mirando lo que estás haciendo…";
const EMPTY = "Miré lo que estás haciendo y no se me ocurre nada útil ahora.";
const ERROR = "No pude pensar una idea: el modelo no contestó.";

/**
 * El Observador en pantalla: el monitor de Daimon en el rincón de la ayuda.
 * Con una idea que salió sola muestra un globito de aviso y espera a que lo
 * toquen; tocado (o cuando la idea se pidió a mano, con Alt+I o desde el
 * Cerebro) la cuenta en el globo de diálogo. No aparece si no hay nada que decir.
 */
export function DaimonObserver({ corner, section, name }: { corner: HelpCorner; section: string; name: string }) {
  const { phase, idea, open } = useObserver();
  const helpOpen = useHelpOpen();
  const talk = useDialogVoice();

  // Alt+I: "¿se te ocurre algo?", desde cualquier sección. Esc cierra.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "i") {
        event.preventDefault();
        void observe("manual", section, name);
      } else if (event.key === "Escape" && open) {
        dismissObserver();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [name, open, section]);

  // La ayuda usa el mismo rincón y el mismo monitor: mientras está abierta, manda ella.
  if (phase === "idle" || helpOpen) return null;

  const left = corner === "bottom-left";
  const text = phase === "ready" ? idea : phase === "empty" ? EMPTY : phase === "error" ? ERROR : null;

  // La caja va al costado del monitor, del lado que da a la pantalla: con Daimon a la derecha
  // queda a su izquierda, y al revés.
  return (
    <div
      data-observer-ui
      data-testid="daimon-observer"
      className={`fixed bottom-4 z-50 flex items-end gap-3 ${left ? "left-4" : "right-4 flex-row-reverse"}`}
    >
      <div className="flex flex-col items-center gap-1">
        <button
          type="button"
          onClick={dismissObserver}
          aria-label={open ? "Cerrar la idea" : "Descartar la idea"}
          title={open ? "Cerrar (Esc)" : "Descartar"}
          className="press flex h-7 w-7 items-center justify-center rounded-full text-ink-faint hover:bg-field hover:text-ink-soft"
        >
          <IconX size={15} />
        </button>
        {open ? (
          <CrtMonitor follow state={phase === "thinking" ? "thinking" : talk.speaking ? "speaking" : "idle"} amplitude={talk.amplitude} size={PRESENCE_MONITOR_SIZE} />
        ) : (
          <button type="button" onClick={openIdea} aria-label={`${name} tiene una idea`} title={`${name} tiene una idea`} className="press relative">
            <CrtMonitor follow state="idle" amplitude={0} size={56} />
            {/* El globito de aviso: hay algo para decir, sin interrumpir. */}
            <span data-testid="observer-dot" aria-hidden className="absolute -right-1 -top-1 h-3.5 w-3.5 rounded-full border-2 border-surface bg-accent" />
          </button>
        )}
      </div>
      {open && (
        <div className="mb-2 w-72">
          <DialogBubble text={text} thinking={phase === "thinking"} thinkingLabel={THINKING} onSpeak={talk.onSpeak} />
        </div>
      )}
    </div>
  );
}
