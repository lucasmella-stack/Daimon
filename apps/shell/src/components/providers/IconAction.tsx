import type { ReactNode } from "react";

import { FOCUS_RING } from "../ui/panel";

/**
 * Un botón que es sólo un ícono: la palabra va en una etiqueta que aparece al pasar el
 * mouse o al llegar con el teclado. Para las acciones de la línea del nombre de un proveedor.
 */
export function IconAction({
  label,
  icon,
  onClick,
  disabled,
  pressed,
  expanded,
  className = "text-ink-faint hover:bg-field hover:text-ink",
}: {
  label: string;
  icon: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  pressed?: boolean;
  expanded?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      aria-expanded={expanded}
      disabled={disabled}
      onClick={onClick}
      className={`group press relative flex h-7 w-7 items-center justify-center rounded-lg transition-[background-color,box-shadow,transform] duration-200 disabled:opacity-50 ${className} ${FOCUS_RING}`}
    >
      {icon}
      <span
        role="tooltip"
        className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-1 -translate-x-1/2 whitespace-nowrap rounded-md bg-(--color-popover) px-2 py-0.5 text-2xs text-ink opacity-0 shadow transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
      >
        {label}
      </span>
    </button>
  );
}
