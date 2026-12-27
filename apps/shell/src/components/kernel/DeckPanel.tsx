import type { ReactNode } from "react";

import { HelpHint } from "../ui/HelpHint";

/**
 * Un panel del tablero del Kernel: sin borde, el relleno más claro que el fondo marca solo el límite sobre el negro de la
 * app, y el título con un signo de pregunta chiquito al lado. La explicación no va escrita
 * debajo del título: sale en un cartelito al tocar el signo, para no cargar la vista
 *.
 */
/**
 * El relleno de los contenedores del tablero y de la barra del Cerebro: un escalón más claro que
 * `surface-raised`, para que el cambio de color se vea sin necesidad de línea.
 */
export const DECK_SURFACE = "bg-[color-mix(in_oklab,var(--color-surface-raised),white_3%)]";

export function DeckPanel({ title, help, children }: { title: string; help: string; children: ReactNode }) {
  return (
    <section aria-label={title} data-deck-panel className={`flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl ${DECK_SURFACE}`}>
      <header className="flex items-center gap-1.5 px-4 pb-2 pt-3">
        <h3 className="text-2xs uppercase tracking-wide text-ink-faint">{title}</h3>
        <HelpHint label={title}>{help}</HelpHint>
      </header>
      {children}
    </section>
  );
}

/** El dato grande de un panel: una cifra con su unidad. */
export function DeckFigure({ children }: { children: ReactNode }) {
  return <p className="px-4 pb-3 text-lg text-ink">{children}</p>;
}
