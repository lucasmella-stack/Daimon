import { useRef, useState, type ReactNode } from "react";
import { IconHelp } from "@tabler/icons-react";

import { Popover } from "./Popover";

/**
 * El signo de pregunta chiquito que va al lado de un título: la explicación sale en un cartelito
 * al tocarlo, en vez de ir escrita debajo y cargar la vista. Nació en el tablero
 * del Kernel y el 24/11 pasó a ser de toda la app.
 */
export function HelpHint({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <button
        ref={anchor}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label={`Qué es «${label}»`}
        aria-expanded={open}
        className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full align-middle text-ink-faint hover:text-ink-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
      >
        <IconHelp size={13} stroke={1.75} aria-hidden />
      </button>
      <Popover open={open} onOpenChange={setOpen} anchorRef={anchor} placement="bottom-start" role="dialog" aria-label={label}>
        <div className="flex max-w-64 flex-col gap-2 px-3 py-2 text-xs normal-case leading-5 tracking-normal text-ink-soft">
          {children}
        </div>
      </Popover>
    </>
  );
}
