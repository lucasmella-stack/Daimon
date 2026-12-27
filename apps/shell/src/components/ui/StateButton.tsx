/**
 * Notify: el botón cuyo texto cambia con el estado.
 *
 * Inspirado en "Notify" (toasts) de bencho.dev (MIT, © 2026 Lorenzo Cabra).
 *
 * Por qué: cuando el control ES la confirmación no hay nada que leer ni que
 * cerrar. Al pulsar, el botón crece hasta el ancho de su nueva etiqueta en vez
 * de saltar de un ancho a otro —las etiquetas están apiladas fuera del flujo y
 * el ancho se mide antes de pintar— y, sólo cuando llega al estado que lo pide,
 * la campana oscila con un golpe amortiguado. Apagar no es un evento que
 * celebrar: la oscilación suena sólo en `pulseOn`.
 *
 * Es un componente controlado: el estado vive en el padre.
 */
import { useLayoutEffect, useRef, useState, type JSX, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";

import { FOCUS_RING } from "./panel";

type Size = "sm" | "md";
type Variant = "primary" | "secondary" | "ghost" | "danger";

/** Curva de todo movimiento de ancho de los bloques de bencho.dev. */
const WIDTH_EASE = "cubic-bezier(0.24, 1.34, 0.38, 1)";

// Estilos de `Button` de panel.tsx, replicados aquí porque no se exportan.
const VARIANT: Record<Variant, string> = {
  primary: "bg-ink text-surface hover:opacity-85",
  secondary: "border border-edge bg-surface-raised text-ink-soft hover:bg-field hover:text-ink",
  ghost: "text-ink-muted hover:bg-field hover:text-ink",
  danger: "border border-red-400/30 text-red-400 hover:bg-red-400/10",
};

const SIZING: Record<Size, string> = {
  sm: "h-7 gap-1.5 px-2.5 text-xs",
  md: "h-9 gap-2 px-3.5 text-sm",
};

const GAP: Record<Size, string> = { sm: "gap-1.5", md: "gap-2" };

export interface StateButtonProps<S extends string> {
  /** Etiqueta por estado; todas se miden aunque sólo se muestre una. */
  labels: Record<S, ReactNode>;
  state: S;
  onClick: () => void;
  variant?: Variant;
  size?: Size;
  /** Icono opcional a la izquierda de la etiqueta. */
  icon?: ReactNode;
  /** El estado en el que el icono hace la oscilación de la campana. */
  pulseOn?: S;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
}

export function StateButton<S extends string>({
  labels,
  state,
  onClick,
  variant = "secondary",
  size = "sm",
  icon,
  pulseOn,
  disabled = false,
  className = "",
  "aria-label": ariaLabel,
}: StateButtonProps<S>): JSX.Element {
  const reducedMotion = useReducedMotion();
  const [width, setWidth] = useState<number | undefined>(undefined);
  const measures = useRef<Record<string, HTMLSpanElement | null>>({});

  // El ancho se mide antes de pintar: el botón llega a su nueva etiqueta
  // creciendo, no cambiando de talla de golpe.
  useLayoutEffect(() => {
    const active = measures.current[state];
    if (active) setWidth(active.offsetWidth);
  }, [state, labels, size, variant, icon]);

  const pulse = pulseOn !== undefined && state === pulseOn;
  const shared = `inline-flex items-center whitespace-nowrap rounded-lg font-semibold ${SIZING[size]} ${VARIANT[variant]}`;

  return (
    <button
      type="button"
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onClick}
      style={{
        width,
        transition: reducedMotion ? undefined : `width 460ms ${WIDTH_EASE}`,
      }}
      className={`press relative shrink-0 justify-center overflow-hidden disabled:pointer-events-none disabled:opacity-40 ${shared} ${FOCUS_RING} ${className}`}
    >
      {(Object.entries(labels) as Array<[string, ReactNode]>).map(([key, node]) => (
        <span
          key={key}
          ref={(element) => {
            measures.current[key] = element;
          }}
          data-measure={key}
          aria-hidden
          className={`pointer-events-none invisible absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 ${shared}`}
        >
          {icon && (
            <span className="inline-flex shrink-0">
              {icon}
            </span>
          )}
          {node}
        </span>
      ))}

      <span className={`relative z-10 inline-flex items-center ${GAP[size]}`}>
        {pulse && !reducedMotion ? (
          <motion.span
            key={state}
            data-part="pulse"
            aria-hidden
            initial={{ rotate: 0 }}
            animate={{ rotate: [0, -17, 14, -9, 6, -3, 0] }}
            transition={{
              duration: 0.82,
              times: [0, 0.11, 0.27, 0.44, 0.61, 0.78, 1],
              ease: "easeOut",
            }}
            style={{ transformOrigin: "50% 16%" }}
            className="inline-flex shrink-0"
          >
            {icon}
          </motion.span>
        ) : (
          icon && (
            <span data-part="icon" aria-hidden className="inline-flex shrink-0">
              {icon}
            </span>
          )
        )}
        <span>{labels[state]}</span>
      </span>
    </button>
  );
}
