/**
 * Carga del shell: un anillo de ocho marcas finas cuya opacidad rota.
 *
 * El porqué (en docs/guides/ui-standard.md, familia "Carga"): Daimon tenía doce
 * iconos `animate-spin` sueltos, cada uno con su estilo; el estándar pide una
 * sola pieza. Las marcas van en `currentColor` para heredar el color de quien
 * lo use, y la animación vive en un `@keyframes` con id propio inyectado por el
 * componente, sin tocar index.css. Con `prefers-reduced-motion` las marcas
 * quedan estáticas.
 *
 * Inspirado en Progress ticks de bencho.dev (MIT, © 2026 Lorenzo Cabra).
 */
import { useId } from "react";
import { useReducedMotion } from "framer-motion";

/** Ocho marcas: 45° entre cada una. */
const TICKS = 8;
/** Una vuelta completa del brillo. */
const DURATION = 0.8;

export interface SpinnerProps {
  size?: 12 | 14 | 16 | 20;
  /** Etiqueta visualmente oculta; se anuncia como `role="status"`. */
  label?: string;
}

export function Spinner({ size = 16, label }: SpinnerProps) {
  const reduceMotion = useReducedMotion();
  // Un `@keyframes` por instancia: compartir el nombre hace que la última
  // en montar pise la animación de las anteriores.
  const animName = `spinner-${useId().replace(/:/g, "")}`;

  const tickWidth = Math.max(1, Math.round(size * 0.1));
  const tickHeight = Math.max(2, Math.round(size * 0.3));

  return (
    <>
      {!reduceMotion && (
        <style>{`@keyframes ${animName}{from{opacity:1}to{opacity:.15}}`}</style>
      )}
      <span
        role="status"
        className="relative inline-block shrink-0 text-current"
        style={{ width: size, height: size }}
      >
        {label !== undefined && <span className="sr-only">{label}</span>}
        {Array.from({ length: TICKS }, (_, i) => (
          <span
            key={i}
            aria-hidden
            className="absolute inset-0"
            style={{ transform: `rotate(${i * (360 / TICKS)}deg)` }}
          >
            <span
              data-part="tick"
              className="absolute left-1/2 top-0 rounded-full bg-current"
              style={{
                width: tickWidth,
                height: tickHeight,
                marginLeft: -tickWidth / 2,
                ...(reduceMotion
                  ? null
                  : {
                      animationName: animName,
                      animationDuration: `${DURATION}s`,
                      animationTimingFunction: "linear",
                      animationIterationCount: "infinite",
                      animationDelay: `${(-i * DURATION) / TICKS}s`,
                    }),
              }}
            />
          </span>
        ))}
      </span>
    </>
  );
}
