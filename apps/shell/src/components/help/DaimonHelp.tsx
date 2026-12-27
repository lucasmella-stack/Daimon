import { useCallback, useEffect, useRef, useState } from "react";
import { IconX } from "@tabler/icons-react";

import { helpElement, helpQuestion, helpTarget } from "../../app/help/helpTarget";
import type { HelpCorner } from "../../app/settingsTypes";
import { CrtMonitor } from "../bubble/CrtMonitor";
import { PRESENCE_MONITOR_SIZE } from "../bubble/presence";
import { DialogBubble } from "../bubble/DialogBubble";
import { useHelpDrag } from "./useHelpDrag";
import { useDialogVoice } from "../../hooks/useDialogVoice";
import { setHelpOpen, useHelpOpen } from "../../hooks/useHelpOpen";

const GREETING = "Hola, ¿en qué puedo ayudarte? Señalá con el clic lo que quieras que te explique.";
const NO_ANSWER = "No pude preguntarle al modelo. Revisá que esté conectado y probá de nuevo.";

/** Lo que muestra el globo: la respuesta (o `null` = el saludo) y si está pensando. */
interface Phase {
  text: string | null;
  thinking: boolean;
}

const GREETING_PHASE: Phase = { text: null, thinking: false };

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

/**
 * La ayuda de Daimon: "Ayuda" en el Cerebro lo hace aparecer en el rincón elegido
 * (Ajustes → Cómo te habla) con el globo.
 * Mientras está abierta, la app entera se puede señalar: lo que está bajo el
 * mouse se resalta y el clic no ejecuta nada — Daimon le pregunta al modelo qué
 * es y lo explica. Esc o la X la cierran y la app vuelve a responder.
 */
export function DaimonHelp({
  corner,
  section,
  ask,
}: {
  corner: HelpCorner;
  /** Dónde está la persona ("Cerebro → Kernel"), para que el modelo sepa de qué se habla. */
  section: string;
  /** Una pregunta suelta al modelo, fuera del historial del chat. */
  ask: (question: string) => Promise<string | null>;
}) {
  const open = useHelpOpen();
  const [phase, setPhase] = useState<Phase>(GREETING_PHASE);
  const [box, setBox] = useState<Box | null>(null);
  const hovered = useRef<Element | null>(null);
  /**
   * Lo que se señaló y Daimon está explicando: queda marcado mientras habla y mientras se pasan
   * las páginas, así se ve de qué está hablando.
   */
  const [pinned, setPinned] = useState<Element | null>(null);
  const [pinnedBox, setPinnedBox] = useState<Box | null>(null);
  /** Cada pregunta tiene su número: una respuesta vieja no pisa a la nueva. */
  const asked = useRef(0);
  const talk = useDialogVoice();
  const drag = useHelpDrag();

  // Cada vez que se abre, Daimon arranca saludando.
  useEffect(() => {
    // Al abrir de nuevo no queda marcado lo de la vez anterior.
    if (open) setPhase(GREETING_PHASE);
    setPinned(null);
  }, [open]);

  // La marca sigue al elemento si la página se desplaza o cambia de tamaño.
  useEffect(() => {
    if (!pinned) {
      setPinnedBox(null);
      return;
    }
    const measure = () => setPinnedBox(boxOf(pinned));
    measure();
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
    };
  }, [pinned]);

  const close = useCallback(() => {
    asked.current += 1;
    hovered.current = null;
    setBox(null);
    setHelpOpen(false);
  }, []);

  const explain = useCallback(
    async (el: Element) => {
      const target = helpTarget(el);
      if (!target) return;
      const id = ++asked.current;
      setPinned(helpElement(el) ?? el);
      setPhase({ text: null, thinking: true });
      const answer = await ask(helpQuestion(target, section));
      if (id !== asked.current) return;
      setPhase({ text: answer ?? NO_ANSWER, thinking: false });
    },
    [ask, section],
  );

  useEffect(() => {
    if (!open) return;
    const onMove = (event: MouseEvent) => {
      const el = event.target instanceof Element ? helpElement(event.target) : null;
      if (el === hovered.current) return;
      hovered.current = el;
      setBox(el ? boxOf(el) : null);
    };
    // Señalar no es usar: el clic (y el pointerdown, que abre menús) no llega a la app.
    const onPress = (event: Event) => {
      if (!(event.target instanceof Element) || event.target.closest("[data-help-ui]")) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type === "click") void explain(event.target);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("pointerdown", onPress, true);
    document.addEventListener("click", onPress, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("pointerdown", onPress, true);
      document.removeEventListener("click", onPress, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [close, explain, open]);

  const side = corner === "bottom-left" ? "left-4" : "right-4";
  const bubbleOnLeft = drag.position ? drag.position.x > window.innerWidth / 2 : corner !== "bottom-left";
  const bubbleBelow = drag.position ? drag.position.y < window.innerHeight / 3 : false;
  return (
    <>
      {open && pinnedBox && (
        <div
          aria-hidden
          data-testid="help-pinned"
          className="pointer-events-none fixed z-40 rounded-md ring-2 ring-(--color-repo-title) ring-offset-2 ring-offset-transparent"
          style={{ top: pinnedBox.top, left: pinnedBox.left, width: pinnedBox.width, height: pinnedBox.height }}
        />
      )}
      {open && box && hovered.current !== pinned && (
        <div
          aria-hidden
          className="pointer-events-none fixed z-40 rounded-md ring-2 ring-accent ring-offset-2 ring-offset-transparent transition-all duration-100"
          style={{ top: box.top, left: box.left, width: box.width, height: box.height }}
        />
      )}
      {open && (
        // El monitor en su rincón, o donde se lo arrastró; la caja al costado, del lado
        // que da al centro de la pantalla, y para abajo si el monitor quedó arriba.
        <div
          data-help-ui
          data-testid="daimon-help"
          className={`fixed z-50 ${drag.position ? "" : `bottom-4 ${side}`}`}
          style={drag.position ? { left: drag.position.x, top: drag.position.y } : undefined}
        >
          <div
            {...drag.handlers}
            data-testid="help-handle"
            title="Arrastrá a Daimon para moverlo"
            className="relative flex cursor-grab touch-none select-none flex-col items-center gap-1 active:cursor-grabbing"
          >
            <button
              type="button"
              onClick={close}
              aria-label="Cerrar la ayuda"
              title="Cerrar la ayuda (Esc)"
              className="press flex h-7 w-7 items-center justify-center rounded-full text-ink-faint hover:bg-field hover:text-ink-soft"
            >
              <IconX size={15} />
            </button>
            <CrtMonitor
              follow
              state={phase.thinking ? "thinking" : talk.speaking ? "speaking" : "idle"}
              amplitude={talk.amplitude}
              size={PRESENCE_MONITOR_SIZE}
            />
            <div
              data-testid="help-bubble"
              className={`absolute w-72 cursor-auto ${bubbleOnLeft ? "right-full mr-3" : "left-full ml-3"} ${bubbleBelow ? "top-8" : "bottom-2"}`}
            >
              <DialogBubble
                text={phase.text ?? (phase.thinking ? null : GREETING)}
                thinking={phase.thinking}
                onSpeak={talk.onSpeak}
                lifted
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function boxOf(el: Element): Box {
  const rect = el.getBoundingClientRect();
  return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
}
