import { useEffect, useRef } from "react";
import type { JSX } from "react";
import { animate, motion, useMotionValue, useReducedMotion } from "framer-motion";

/**
 * Interruptor rectangular, de la familia de las teclas de la app: pista de
 * esquinas chicas y un pulgar cuadrado con una muesca. Al conmutar, el pulgar
 * se estira hacia donde va y se recoge al llegar (squash & stretch), montado
 * en un muelle; sin filtros SVG, que WebKitGTK dibuja a medias. Es un
 * componente controlado: el estado vive en el padre.
 */

// Pista 36×20 y pulgar de 14, con 3px de aire a cada lado.
const TRACK_WIDTH = 36;
const THUMB_SIZE = 14;
const PADDING = 3;
const OFF_X = PADDING;
const ON_X = TRACK_WIDTH - THUMB_SIZE - PADDING; // 19
/** Cuánto se estira el pulgar a mitad de camino. */
const STRETCH = 1.5;

export function Switch(props: {
  checked: boolean;
  onChange: (next: boolean) => void;
  "aria-label"?: string;
  id?: string;
  disabled?: boolean;
  className?: string;
}): JSX.Element {
  const { checked, onChange, disabled = false, className } = props;
  const reducedMotion = useReducedMotion();

  const x = useMotionValue(checked ? ON_X : OFF_X);
  const scaleX = useMotionValue(1);
  const previous = useRef(checked);

  useEffect(() => {
    const target = checked ? ON_X : OFF_X;
    const changed = previous.current !== checked;
    previous.current = checked;
    if (reducedMotion || !changed) {
      // Al montar (o sin movimiento) el pulgar ya está donde va: nada que animar.
      x.set(target);
      scaleX.set(1);
      return;
    }
    const move = animate(x, target, { type: "spring", stiffness: 520, damping: 34, mass: 0.8 });
    const stretch = animate(scaleX, [1, STRETCH, 1], { duration: 0.3, times: [0, 0.35, 1], ease: "easeOut" });
    return () => {
      move.stop();
      stretch.stop();
    };
  }, [checked, reducedMotion, x, scaleX]);

  const toggle = () => {
    if (disabled) return;
    onChange(!checked);
  };

  return (
    <button
      type="button"
      role="switch"
      id={props.id}
      aria-label={props["aria-label"]}
      aria-checked={checked}
      disabled={disabled}
      onClick={toggle}
      onKeyDown={(event) => {
        // Un `<button>` nativo ya conmuta con Espacio y Enter; se maneja acá
        // para poder frenar el scroll y para cortar en seco si está apagado
        // (los eventos despachados a mano sobre un disabled igual llegan).
        if (event.key === " " || event.key === "Enter") {
          event.preventDefault();
          toggle();
        }
      }}
      className={[
        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center overflow-hidden rounded-md transition-[background-color,box-shadow] duration-200",
        "shadow-[inset_0_0_0_1px_var(--color-edge),inset_0_1px_2px_rgb(0_0_0/0.08)] hover:shadow-[inset_0_0_0_1px_var(--color-divider),inset_0_1px_2px_rgb(0_0_0/0.08)]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/30",
        "disabled:cursor-not-allowed disabled:opacity-40",
        checked ? "bg-accent" : "bg-field",
        className ?? "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <motion.span
        aria-hidden
        data-part="thumb"
        className={`absolute left-0 top-[3px] flex h-3.5 w-3.5 items-center justify-center rounded-[4px] shadow-[0_1px_2px_rgb(0_0_0/0.22)] transition-colors duration-200 ${
          checked ? "bg-surface text-accent" : "bg-ink-faint text-field"
        }`}
        // Se estira desde el borde de atrás: el frente llega primero. La pista
        // recorta (`overflow-hidden`) el píxel que asoma a mitad de camino.
        style={{ x, scaleX, originX: checked ? 0 : 1 }}
      >
        <span className="h-1.5 w-px rounded-full bg-current opacity-70" />
      </motion.span>
    </button>
  );
}
