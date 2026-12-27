// Inspirado en el indicador único que se desliza de bencho.dev (MIT, © 2026
// Lorenzo Cabra).
//
// Por qué existe: Chat/Work, las pestañas de misMEM y la barra de actividad que
// tenía el editor eran tres selectores segmentados con tres maneras distintas de
// marcar lo elegido. Acá el fondo activo es UNA sola forma (`layoutId`) que VIAJA de la
// opción anterior a la nueva con un muelle sin rebote; nunca se apaga en una y
// se enciende en otra, que es lo que abarata el control. `variant` decide si el
// grupo se anuncia como radios (una elección) o como pestañas (una vista), pero
// el movimiento y los tokens son los mismos. El `layoutId` sale de `useId` para
// que dos segmentados en la misma pantalla no compartan el indicador.
import { useId, useRef, type JSX, type KeyboardEvent, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";

import { FOCUS_RING } from "./panel";

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  /** Ícono opcional a la izquierda de la etiqueta (hereda el color del texto). */
  icon?: ReactNode;
  /** Nombre accesible cuando la etiqueta visible no alcanza (p. ej. sólo ícono). */
  "aria-label"?: string;
}

export interface SegmentedProps<T extends string> {
  value: T;
  options: SegmentedOption<T>[];
  onChange: (value: T) => void;
  /** Tocar la opción que ya está elegida: no cambia el valor, pero puede volver al inicio. */
  onReselect?: (value: T) => void;
  "aria-label"?: string;
  /** `radio` (elección, aria-checked) o `tabs` (vistas, aria-selected). */
  variant?: "radio" | "tabs";
  size?: "sm" | "md";
  orientation?: "horizontal" | "vertical";
  /** `pill` usa radios completos (p. ej. el Chat/Work del compositor). */
  shape?: "rounded" | "pill";
  className?: string;
}

// Muelle firme y sin overshoot para el viaje del indicador.
const SLIDE_TRANSITION = { type: "spring", stiffness: 500, damping: 40 } as const;

/**
 * Selector segmentado / pestañas: un contenedor con un único indicador que se
 * desliza hacia la opción activa. Componente controlado.
 */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  onReselect,
  "aria-label": ariaLabel,
  variant = "radio",
  size = "md",
  orientation = "horizontal",
  shape = "rounded",
  className = "",
}: SegmentedProps<T>): JSX.Element {
  const reduceMotion = useReducedMotion();
  // Un `layoutId` por instancia: si dos segmentados compartieran el mismo, el
  // indicador de uno saltaría al otro. `useId` es estable entre renders.
  const layoutId = useId();
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);

  const isTabs = variant === "tabs";
  const horizontal = orientation === "horizontal";
  const activeIndex = options.findIndex((option) => option.value === value);
  // Foco inicial cuando el valor no está entre las opciones: la primera.
  const focusIndex = activeIndex >= 0 ? activeIndex : 0;

  const selectAt = (index: number) => {
    const option = options[index];
    if (!option) return;
    if (option.value !== value) onChange(option.value);
    else onReselect?.(option.value);
    buttons.current[index]?.focus();
  };

  const move = (delta: -1 | 1) => {
    const count = options.length;
    if (count === 0) return;
    const from = activeIndex >= 0 ? activeIndex : 0;
    selectAt((from + delta + count) % count);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    // En tabs sólo mueve la flecha del eje (APG); en radio valen las cuatro.
    const forward =
      event.key === (horizontal ? "ArrowRight" : "ArrowDown") ||
      (!isTabs && (event.key === "ArrowRight" || event.key === "ArrowDown"));
    const backward =
      event.key === (horizontal ? "ArrowLeft" : "ArrowUp") ||
      (!isTabs && (event.key === "ArrowLeft" || event.key === "ArrowUp"));

    if (forward) {
      event.preventDefault();
      move(1);
      return;
    }
    if (backward) {
      event.preventDefault();
      move(-1);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      selectAt(0);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      selectAt(options.length - 1);
    }
  };

  const shapeClass = shape === "pill" ? "rounded-full" : "rounded-lg";
  const itemShape = shape === "pill" ? "rounded-full" : "rounded-md";
  const sizing = size === "sm" ? "gap-1.5 px-2.5 py-1 text-xs" : "gap-2 px-3 py-1.5 text-sm";

  const containerClass = [
    "relative border border-edge bg-field p-0.5",
    horizontal ? "inline-grid items-stretch" : "inline-flex flex-col items-stretch",
    shapeClass,
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      role={isTabs ? "tablist" : "radiogroup"}
      aria-label={ariaLabel}
      aria-orientation={orientation}
      // Columnas de igual ancho en horizontal: con una fuente proporcional, las
      // etiquetas no miden lo mismo y el indicador quedaría corrido.
      style={horizontal ? { gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` } : undefined}
      className={containerClass}
    >
      {options.map((option, index) => {
        const active = index === activeIndex;
        const label = option["aria-label"];
        const indicatorClass = `keycap pointer-events-none absolute inset-0 border ${itemShape}`;
        return (
          <div key={option.value} className="relative flex">
            {/* El indicador va DEBAJO del botón (z-10) para que el anillo de foco
                `inset` del botón no quede tapado por su fondo. */}
            {active &&
              (reduceMotion ? (
                <span data-testid="segmented-indicator" aria-hidden="true" className={indicatorClass} />
              ) : (
                <motion.span
                  data-testid="segmented-indicator"
                  data-segmented-layout={layoutId}
                  aria-hidden="true"
                  layoutId={layoutId}
                  transition={SLIDE_TRANSITION}
                  className={indicatorClass}
                />
              ))}
            <button
              type="button"
              ref={(element) => {
                buttons.current[index] = element;
              }}
              role={isTabs ? "tab" : "radio"}
              aria-checked={isTabs ? undefined : active}
              aria-selected={isTabs ? active : undefined}
              aria-label={label}
              tabIndex={index === focusIndex ? 0 : -1}
              onClick={() => selectAt(index)}
              onKeyDown={onKeyDown}
              className={`relative z-10 flex h-full w-full items-center justify-center font-medium transition-colors ${sizing} ${itemShape} ${FOCUS_RING} ${
                active ? "text-ink" : "text-ink-faint hover:text-ink-soft"
              }`}
            >
              {option.icon && (
                <span aria-hidden="true" className="shrink-0">
                  {option.icon}
                </span>
              )}
              {/* Sin etiqueta no va el span: el `gap` corría el ícono del centro. */}
              {option.label ? <span className="truncate">{option.label}</span> : null}
            </button>
          </div>
        );
      })}
    </div>
  );
}
