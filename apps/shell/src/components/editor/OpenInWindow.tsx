import { createContext, useContext } from 'react';
import { IconShare } from '@tabler/icons-react';

/** El color de los cables del modo Argos; `null` fuera de él. */
export const ArgosLine = createContext<string | null>(null);

/**
 * El botón de lo que se abre en su propia ventana del tablero: del color de los
 * cables, al final de su renglón. Sólo existe en el modo Argos.
 */
export function OpenInWindow({ name, onOpen }: { name: string; onOpen: () => void }) {
  const color = useContext(ArgosLine);
  if (!color) return null;
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`Abrir ${name} en una ventana`}
      title="Abrir en una ventana"
      style={{ color }}
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded transition hover:bg-edge focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
    >
      <IconShare size={14} />
    </button>
  );
}
