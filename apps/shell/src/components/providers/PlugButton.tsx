import { IconAction } from "./IconAction";

/**
 * El enchufe dibujado a mano (16/12): el de Tabler «conectado» se leía desenchufado. Afuera queda un
 * hueco entre las patas y el tomacorriente; en uso el enchufe entra, se pone verde y el botón se hunde.
 */
function Plug({ inside }: { inside: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={16}
      height={16}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {/* El tomacorriente, fijo a la derecha. */}
      <path d="M17 5.5h2.5a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H17" />
      <g
        data-enchufe={inside ? "adentro" : "afuera"}
        className="transition-transform duration-300 ease-out"
        style={{ transform: `translateX(${inside ? 3 : 0}px)` }}
      >
        <path d="M2 12h4" />
        <rect x="6" y="8" width="6" height="8" rx="1.5" />
        <path d="M12 10h2.5M12 14h2.5" />
      </g>
    </svg>
  );
}

/** «Usar» una conexión: un enchufe con la palabra en la etiqueta; en uso, enchufado, verde y hundido. */
export function PlugButton({ active, disabled, onClick }: { active: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <IconAction
      label={active ? "En uso" : "Usar"}
      pressed={active}
      disabled={disabled}
      onClick={active ? undefined : onClick}
      icon={<Plug inside={active} />}
      className={
        active
          ? "translate-y-px bg-field text-emerald-500 shadow-inner"
          : "text-ink-faint hover:bg-field hover:text-ink"
      }
    />
  );
}
