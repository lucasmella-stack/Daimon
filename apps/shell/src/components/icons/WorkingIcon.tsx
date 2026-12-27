import { WORKING_ICON_MOTION, WORKING_ICON_STEPS, workingIconDelay } from "@daimon/core";

/**
 * «Trabajando», en toda la app: el ícono de Bots como un secuenciador, sus nueve
 * puntos encendiéndose de a uno, subiendo columna por columna (`.working-step` en `index.css`). La misma
 * secuencia y los mismos tiempos que el teléfono, del core. Con «reducir movimiento» queda quieto y
 * entero: el ícono de Bots de siempre.
 */
export function WorkingIcon({ size = 13, className, label = "Trabajando" }: { size?: number; className?: string; label?: string }) {
  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      className={className}
    >
      <title>{label}</title>
      {WORKING_ICON_STEPS.map(({ cx, cy, r }, index) => (
        <circle
          key={`${cx}-${cy}`}
          className="working-step"
          cx={cx}
          cy={cy}
          r={r}
          style={{ animationDuration: `${WORKING_ICON_MOTION.cycleMs}ms`, animationDelay: `${workingIconDelay(index)}ms` }}
        />
      ))}
    </svg>
  );
}
