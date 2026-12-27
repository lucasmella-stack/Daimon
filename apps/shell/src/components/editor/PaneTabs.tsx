import { IconX } from "@tabler/icons-react";

import type { PaneId } from "../../app/paneStack";
import { PANE_META } from "./PaneStackView";

const MAX_NAMED_PANES = 2;

/**
 * Las pestañas de la columna de paneles, como las de Claude: una por panel abierto,
 * con su ícono y su nombre, la del frente marcada, y cada una con su × para cerrarla. Antes sólo se
 * veía el nombre del panel del frente y una × suelta; para cambiar había que ir a la barra del chat.
 */
export function PaneTabs({
  panes,
  active,
  onSelect,
  onClose,
  ownTabs = [],
}: {
  panes: readonly PaneId[];
  /**
   * Los paneles que dibujan sus propias pestañas en esta fila (la Terminal, una por terminal): al
   * frente, la suya se saca para no decir dos veces lo mismo, como Claude.
   */
  ownTabs?: readonly PaneId[];
  active: PaneId | null;
  onSelect: (pane: PaneId) => void;
  onClose: (pane: PaneId) => void;
}) {
  // Con todos los nombres no entraban: la fila se corría y la pestaña elegida quedaba afuera. Desde
  // tres paneles, sólo la del frente lleva nombre y las otras su ícono.
  const compact = panes.length > MAX_NAMED_PANES;
  return (
    <div role="tablist" aria-label="Paneles abiertos" className="flex min-w-0 shrink items-center gap-1 overflow-x-auto [scrollbar-width:none]">
      {panes.filter((pane) => !(pane === active && ownTabs.includes(pane))).map((pane) => {
        const selected = pane === active;
        const { label, icon } = PANE_META[pane];
        return (
          <div
            key={pane}
            className={`flex h-7 shrink-0 items-center rounded-md border text-sm transition ${
              selected
                ? "border-divider bg-surface text-ink"
                : "border-transparent text-ink-muted hover:bg-edge/60 hover:text-ink-soft"
            }`}
          >
            <button
              type="button"
              role="tab"
              aria-selected={selected}
              title={compact && !selected ? label : undefined}
              onClick={() => onSelect(pane)}
              onAuxClick={(event) => {
                if (event.button === 1) onClose(pane);
              }}
              className="flex h-full items-center gap-1.5 pl-2 pr-1 font-medium focus-visible:outline-none"
            >
              <span aria-hidden="true" className="flex shrink-0">
                {icon}
              </span>
              <span className={compact && !selected ? "sr-only" : undefined}>{label}</span>
            </button>
            <button
              type="button"
              onClick={() => onClose(pane)}
              aria-label={`Cerrar ${label}`}
              title={`Cerrar ${label}`}
              className="mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded text-ink-faint transition hover:bg-edge hover:text-ink"
            >
              <IconX size={13} stroke={2} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
