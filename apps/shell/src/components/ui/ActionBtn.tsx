import type { ButtonHTMLAttributes } from "react";

/** El botón redondo de ícono de los composers (micrófono, pantalla, adjuntar). */
export function ActionBtn({
  children,
  active = false,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }) {
  return (
    <button
      // Todos los llamadores lo pasan; el default evita un submit si alguno lo olvida.
      type="button"
      {...props}
      className={`press flex h-9 w-9 items-center justify-center rounded-full ${
        active ? "text-emerald-400" : "text-ink-faint hover:bg-field hover:text-ink-soft"
      }`}
    >
      {children}
    </button>
  );
}
