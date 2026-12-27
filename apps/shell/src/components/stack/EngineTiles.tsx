import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { GroupAdd } from "../ui/GroupAdd";
import { HelpHint } from "../ui/HelpHint";
import { FOCUS_RING, GroupLabel } from "../ui/panel";
import { useDismissOpenTile } from "../ui/useDismissOpenTile";
import { useRevealWhenOpened } from "../ui/useRevealWhenOpened";

/** Lo que cuelga de la cajita abierta: es lo que puede caer fuera de la vista. */
const openPanel = (tile: HTMLElement) => tile.querySelector<HTMLElement>("[data-engine-panel]");

/** El color va en el punto, nunca en el texto. */
export type EngineDot = "en uso" | "listo" | "falta" | "problema";

const DOT: Record<EngineDot, string> = {
  "en uso": "bg-emerald-500",
  listo: "bg-sky-500",
  falta: "bg-slate-400",
  problema: "bg-amber-500",
};

export interface EngineTile {
  id: string;
  name: string;
  logo: ReactNode;
  /** Lo que se lee debajo del nombre: el estado real del motor. */
  status: string;
  dot: EngineDot;
  /** Es lo normal (sin conectar): no se escribe, queda sólo para el lector de pantalla. */
  quiet?: boolean;
  /**
   * Lo que conviene saber y no hace falta tener siempre a la vista (qué es, a quién se manda qué):
   * va en el «?» de al lado del nombre, el mismo de Modelos (`HelpHint`), y no escrito en la cajita
   *.
   */
  hint?: string;
}

/**
 * Los motores de un sentido como cajitas, igual que los proveedores de Modelos: logo, nombre y
 * estado real, sin borde (el relleno marca el límite, `.deck-block`). Un clic abre el motor en su
 * mismo lugar, hacia abajo y sobre su propio ancho, encima de lo que hay debajo: antes la cajita
 * se estiraba a todo el ancho de la ventana y corría el resto. Se cierra con Escape
 * o tocando afuera; adentro van sólo divisorias.
 */
export function EngineTiles({
  label,
  tiles,
  selected,
  onSelect,
  add,
  children,
}: {
  label: string;
  tiles: EngineTile[];
  selected: string | null;
  onSelect: (id: string) => void;
  /**
   * El «+» de al lado del título: abre la cajita donde se agrega algo a este grupo.
   * `open` la deja abierta (no la alterna) y `what` dice qué se agrega, para quien no ve el ícono.
   */
  add?: { what: string; open: () => void };
  /** Lo que va adentro de la cajita abierta. */
  children?: ReactNode;
}) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const openRef = useRef<HTMLDivElement | null>(null);
  // Después del «+», el cursor va al primer campo de lo que se abrió (o a su primer botón).
  const [addRequests, setAddRequests] = useState(0);
  useEffect(() => {
    if (addRequests === 0) return;
    // La cajita puede estar en el grupo de al lado (los de Conexiones comparten «Otro servidor MCP»).
    const panel =
      sectionRef.current?.querySelector<HTMLElement>("[data-engine-panel]") ??
      document.querySelector<HTMLElement>("[data-engine-panel]");
    panel?.scrollIntoView?.({ block: "nearest" });
    panel?.querySelector<HTMLElement>("input, textarea, select, button")?.focus();
  }, [addRequests]);
  const close = useCallback(() => {
    if (selected) onSelect(selected);
  }, [selected, onSelect]);
  useDismissOpenTile(openRef, selected !== null, close);
  // Sólo cuenta la cajita de este grupo: con la de otro abierta, `openRef` está vacío y no hace nada.
  useRevealWhenOpened(openRef, tiles.some((tile) => tile.id === selected) ? selected : null, openPanel);

  return (
    <section ref={sectionRef} aria-label={label}>
      <GroupLabel>
        {label}
        {add && (
          <GroupAdd
            what={add.what}
            onAdd={() => {
              add.open();
              setAddRequests((count) => count + 1);
            }}
          />
        )}
      </GroupLabel>
      <div className="grid grid-cols-2 gap-2 px-4 sm:grid-cols-3 xl:grid-cols-4">
        {tiles.map((tile) => {
          const open = selected === tile.id;
          const head = (
            <button
              type="button"
              aria-pressed={open}
              onClick={() => onSelect(tile.id)}
              className={`press flex w-full min-w-0 items-center gap-3 p-3 text-left ${open ? "" : "deck-block"} ${FOCUS_RING}`}
            >
              {tile.logo}
              <span className="flex min-h-9 min-w-0 flex-col justify-center">
                {/* Con ayuda, el nombre deja lugar para el «?» que va encima (ver `hint` más abajo). */}
                <span className={`block truncate text-sm text-ink ${tile.hint ? "pr-6" : ""}`}>{tile.name}</span>
                <span className={tile.quiet ? "sr-only" : "flex items-center gap-1.5 text-2xs text-ink-faint"}>
                  <span aria-hidden className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT[tile.dot]}`} />
                  <span className="truncate">{tile.status}</span>
                </span>
              </span>
            </button>
          );
          // El «?» no puede ir adentro del botón de la cajita (un botón dentro de otro): va encima,
          // en una capa que repite el logo y el nombre sin verse, para caer justo al lado del nombre.
          const hint = tile.hint && (
            <span className="pointer-events-none absolute inset-0 flex items-center gap-3 p-3">
              <span aria-hidden className="invisible flex shrink-0">
                {tile.logo}
              </span>
              <span className="flex min-h-9 min-w-0 flex-col justify-center">
                <span className="flex items-center gap-1.5 text-sm">
                  <span aria-hidden data-name={tile.name} className="invisible truncate before:content-[attr(data-name)]" />
                  <span className="pointer-events-auto flex">
                    <HelpHint label={tile.name}>{tile.hint}</HelpHint>
                  </span>
                </span>
                {!tile.quiet && (
                  <span aria-hidden className="invisible block text-2xs">
                    ·
                  </span>
                )}
              </span>
            </span>
          );
          if (!open) {
            return (
              <div key={tile.id} className="relative flex">
                {head}
                {hint}
              </div>
            );
          }
          // La cabecera queda en su celda y el resto cuelga debajo, del mismo ancho, por encima
          // de lo que sigue. Opacos, como los menús: la cajita común dejaría ver lo de abajo.
          return (
            <div key={tile.id} ref={openRef} data-engine-open={tile.id} className="relative">
              <div className="relative rounded-t-xl border border-b-0 border-edge bg-(--color-popover)">
                {head}
                {hint}
              </div>
              {/* El margen de arriba es la cabecera: al llevar la pantalla a lo abierto (ver
                  `useRevealWhenOpened`) tiene que verse de qué cajita cuelga, no sólo lo de adentro. */}
              <div
                data-engine-panel
                className="absolute inset-x-0 top-full z-20 scroll-mb-4 scroll-mt-20 divide-y divide-edge rounded-b-xl border border-edge bg-(--color-popover) shadow-[0_12px_32px_-8px_rgb(0_0_0/0.55)]"
              >
                {children}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** Una fila dentro de una cajita abierta: qué es, un detalle y su acción a la derecha. */
export function EngineRow({ title, detail, children }: { title: ReactNode; detail?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
      <div className="min-w-0">
        <p className="truncate text-sm text-ink">{title}</p>
        {detail && <p className="text-2xs text-ink-faint">{detail}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

/** "en uso" como marca, donde las demás filas tienen un botón. */
export function InUse() {
  return <span className="rounded-full bg-field px-2 py-0.5 text-2xs text-ink-muted">en uso</span>;
}
