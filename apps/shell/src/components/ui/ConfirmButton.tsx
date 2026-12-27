/**
 * Inline confirm: el botón ES su propio diálogo.
 *
 * Inspirado en "Inline confirm" de bencho.dev (MIT, © 2026 Lorenzo Cabra).
 *
 * Por qué: un modal mueve la atención lejos del control que acabas de pulsar
 * para preguntar algo que nace aquí mismo. Esta pieza no abre nada encima:
 * ocupa el sitio del botón y lleva al mismo contenedor la pregunta, los dos
 * botones y el "Deshacer". La animación ES el ancho: se mide antes de pintar
 * el contenido de cada fase y el contenedor transiciona su ancho, así el
 * diálogo nace del botón en vez de aparecer de la nada.
 *
 * Deshacer no necesita API de restaurar: si el consumidor NO pasa `onUndo`,
 * la acción destructiva se aplaza hasta que termina la ventana, y "Deshacer"
 * la cancela. Así sirve para borrados reales sin viaje de vuelta. Sólo
 * Deshacer cancela: si el botón se desmonta en la ventana, la acción corre ya.
 */
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { motion, useReducedMotion } from "framer-motion";

import { FOCUS_RING } from "./panel";

type Phase = "idle" | "asking" | "done";
type Size = "sm" | "md";

/** Curva de todo movimiento de ancho de los bloques de bencho.dev. */
const WIDTH_EASE = "cubic-bezier(0.24, 1.34, 0.38, 1)";

const PAD: Record<Size, string> = {
  sm: "gap-1.5 px-2.5 text-xs",
  md: "gap-2 px-3.5 text-sm",
};
const HEIGHT: Record<Size, string> = { sm: "h-7", md: "h-9" };

const MINI_BUTTON = `press inline-flex h-5 shrink-0 items-center rounded px-1.5 text-xs font-medium ${FOCUS_RING}`;

export interface ConfirmButtonProps {
  /** Acción en reposo. */
  label: ReactNode;
  /** Texto del botón que confirma. */
  confirmLabel?: ReactNode;
  /** La pregunta de la fase intermedia. */
  question?: ReactNode;
  /** Texto de la fase final, junto a "Deshacer". */
  doneLabel?: ReactNode;
  /** Milisegundos que vive la fase final antes de volver al reposo. */
  undoMs?: number;
  onConfirm: () => void | Promise<void>;
  /** Si existe, se llama al deshacer y `onConfirm` corre al confirmar. */
  onUndo?: () => void;
  /** Confirmar en rojo, como estado destructivo. */
  danger?: boolean;
  size?: Size;
  /** Icono opcional a la izquierda de la acción en reposo. */
  icon?: ReactNode;
  /** En reposo, sólo el ícono o el texto: sin recuadro ni fondo. La pregunta sí lleva su caja. */
  bare?: boolean;
  disabled?: boolean;
  /** Arranca preguntando: la acción ya se eligió en otro lado (p. ej. un menú). */
  startAsking?: boolean;
  /**
   * Avisa cuando vuelve al reposo (canceló o venció la ventana), para
   * desmontarlo. Con él el foco no vuelve al botón: lo devuelve quien lo monta.
   */
  onSettle?: () => void;
}

export function ConfirmButton({
  label,
  confirmLabel = "Confirmar",
  question = "¿Seguro?",
  doneLabel,
  undoMs = 4000,
  onConfirm,
  onUndo,
  danger = false,
  size = "sm",
  icon,
  bare = false,
  disabled = false,
  startAsking = false,
  onSettle,
}: ConfirmButtonProps) {
  const reducedMotion = useReducedMotion();

  const [phase, setPhase] = useState<Phase>(startAsking ? "asking" : "idle");
  const [width, setWidth] = useState<number | undefined>(undefined);
  const [measured, setMeasured] = useState(false);
  const [burnKey, setBurnKey] = useState(0);

  const shellRef = useRef<HTMLDivElement | null>(null);
  const layerRefs = useRef<Record<Phase, HTMLElement | null>>({
    idle: null,
    asking: null,
    done: null,
  });
  const idleRef = useRef<HTMLButtonElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** La acción confirmada que espera el fin de la ventana (sin `onUndo`). */
  const pending = useRef<ConfirmButtonProps["onConfirm"] | null>(null);
  const previous = useRef<Phase>("idle");
  const questionId = useId();

  const resolvedDone = doneLabel ?? confirmLabel;

  const clearTimer = () => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  };

  useEffect(
    () => () => {
      clearTimer();
      const run = pending.current;
      pending.current = null;
      if (run) void run();
    },
    [],
  );

  // El ancho de cada fase se mide fuera del flujo ANTES de pintar; el
  // contenedor sólo transiciona hasta ese ancho. Nunca hay un salto.
  useLayoutEffect(() => {
    const layer = layerRefs.current[phase];
    if (layer) setWidth(layer.offsetWidth);
    setMeasured(true);
  }, [phase, size, label, question, confirmLabel, doneLabel, icon, danger]);

  // El foco acompaña a la fase, pero sólo al CAMBIAR: al montar no se roba
  // (salvo con `startAsking`, que nace de una elección y espera la respuesta).
  const onSettleRef = useRef(onSettle);
  onSettleRef.current = onSettle;
  useEffect(() => {
    if (phase === "asking" && previous.current !== "asking") cancelRef.current?.focus();
    if (phase === "idle" && previous.current !== "idle") {
      if (onSettleRef.current) onSettleRef.current();
      else idleRef.current?.focus();
    }
    previous.current = phase;
  }, [phase]);

  // Mientras se pregunta, Escape o un clic fuera de la caja vuelven al reposo.
  useEffect(() => {
    if (phase !== "asking") return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && shellRef.current?.contains(target)) return;
      setPhase("idle");
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setPhase("idle");
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [phase]);

  const ask = () => {
    if (disabled) return;
    setPhase("asking");
  };

  const cancel = () => {
    clearTimer();
    setPhase("idle");
  };

  const confirm = () => {
    if (disabled) return;
    clearTimer();
    // Con `onUndo` la acción ya se aplicó (y puede deshacerse); sin él, la
    // acción espera al final de la ventana para que Deshacer la cancele.
    if (onUndo) void onConfirm();
    else pending.current = onConfirm;
    setBurnKey((key) => key + 1);
    setPhase("done");
    timer.current = setTimeout(() => {
      timer.current = null;
      const run = pending.current;
      pending.current = null;
      if (run) void run();
      setPhase("idle");
    }, undoMs);
  };

  const undo = () => {
    clearTimer();
    pending.current = null;
    if (onUndo) onUndo();
    setPhase("idle");
  };

  const hide = (target: Phase) => (phase === target ? "" : "invisible pointer-events-none");
  const layerBase = `absolute left-1/2 top-0 flex h-full -translate-x-1/2 items-center whitespace-nowrap rounded-lg border font-medium ${PAD[size]}`;

  return (
    <div
      ref={shellRef}
      data-part="shell"
      className={`relative inline-flex shrink-0 overflow-hidden rounded-lg ${HEIGHT[size]}`}
      style={{
        width,
        transition: measured && !reducedMotion ? `width 340ms ${WIDTH_EASE}` : undefined,
      }}
    >
      {/* aria-live: la pregunta y el final también se leen, no sólo se ven. */}
      <span role="status" aria-live="polite" className="sr-only">
        {phase === "asking" ? question : phase === "done" ? resolvedDone : ""}
      </span>

      <button
        ref={(element) => {
          layerRefs.current.idle = element;
          idleRef.current = element;
        }}
        type="button"
        data-measure="idle"
        disabled={disabled}
        aria-hidden={phase !== "idle"}
        tabIndex={phase === "idle" ? undefined : -1}
        onClick={ask}
        className={`${layerBase} press ${bare ? "border-transparent bg-transparent text-ink-faint hover:text-ink" : "border-edge bg-surface-raised text-ink-soft hover:bg-field hover:text-ink"} disabled:pointer-events-none disabled:opacity-40 ${FOCUS_RING} ${hide("idle")}`}
      >
        {icon && (
          <span aria-hidden className="inline-flex shrink-0">
            {icon}
          </span>
        )}
        <span>{label}</span>
      </button>

      <div
        ref={(element) => {
          layerRefs.current.asking = element;
        }}
        data-measure="asking"
        aria-hidden={phase !== "asking"}
        className={`${layerBase} border-edge bg-surface-raised text-ink-soft ${hide("asking")}`}
      >
        <span id={questionId} className="text-ink-muted">
          {question}
        </span>
        <button
          ref={cancelRef}
          type="button"
          aria-describedby={questionId}
          tabIndex={phase === "asking" ? undefined : -1}
          onClick={cancel}
          className={`${MINI_BUTTON} text-ink-muted hover:bg-field hover:text-ink`}
        >
          Cancelar
        </button>
        <button
          type="button"
          aria-describedby={questionId}
          tabIndex={phase === "asking" ? undefined : -1}
          onClick={confirm}
          className={`${MINI_BUTTON} ${
            danger ? "bg-red-500 text-white hover:bg-red-500/90" : "bg-ink text-surface hover:opacity-85"
          }`}
        >
          {confirmLabel}
        </button>
      </div>

      <div
        ref={(element) => {
          layerRefs.current.done = element;
        }}
        data-measure="done"
        aria-hidden={phase !== "done"}
        className={`${layerBase} border-edge bg-surface-raised text-ink ${hide("done")}`}
      >
        <span className="text-ink-soft">{resolvedDone}</span>
        <button
          type="button"
          tabIndex={phase === "done" ? undefined : -1}
          onClick={undo}
          className={`${MINI_BUTTON} text-ink-muted hover:bg-field hover:text-ink`}
        >
          Deshacer
        </button>
        {/* La barra se consume durante la ventana de deshacer. */}
        {reducedMotion ? (
          <span aria-hidden className={`absolute bottom-0 left-0 h-0.5 w-full ${danger ? "bg-red-400" : "bg-ink"}`} />
        ) : (
          <motion.span
            key={burnKey}
            aria-hidden
            data-part="burn"
            initial={{ scaleX: 1 }}
            animate={{ scaleX: 0 }}
            transition={{ duration: undoMs / 1000, ease: "linear" }}
            className={`absolute bottom-0 left-0 h-0.5 w-full origin-left ${danger ? "bg-red-400" : "bg-ink"}`}
          />
        )}
      </div>
    </div>
  );
}
