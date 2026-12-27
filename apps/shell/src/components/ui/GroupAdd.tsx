import { IconPlus } from "@tabler/icons-react";

/**
 * El «+» de al lado del título de un grupo: agrega algo a ese grupo. `what` dice
 * qué, para quien no ve el ícono («Agregar una cuenta de correo»).
 */
export function GroupAdd({ what, onAdd }: { what: string; onAdd: () => void }) {
  return (
    <button
      type="button"
      aria-label={`Agregar ${what}`}
      title={`Agregar ${what}`}
      onClick={onAdd}
      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-ink-faint hover:text-ink-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
    >
      <IconPlus size={13} stroke={2} aria-hidden />
    </button>
  );
}
