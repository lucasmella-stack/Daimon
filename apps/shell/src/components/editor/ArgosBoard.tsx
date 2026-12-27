import type { ArgosHandle, ArgosLayout, Rect } from "../../app/argosLayout";
import type { PaneId } from "../../app/paneStack";
import { PANE_META } from "./PaneStackView";

export const rectStyle = ({ x, y, w, h }: Rect) => ({ left: x, top: y, width: w, height: h });

/**
 * El fondo del tablero de Argos: los cables, de la charla a cada panel, y un cubo por cada panel que
 * no está a la vista. Las pantallas abiertas son los paneles de siempre, ubicados por `PaneStackView`.
 */
export function ArgosBoard({
  layout,
  color,
  working,
  behind,
  asking = null,
  onOpen,
  onResize,
  onResetSize,
}: {
  layout: ArgosLayout;
  /** El de la sesión: el mismo de su pestaña. */
  color: string;
  /** La sesión está trabajando: corre una luz por los cables. */
  working: boolean;
  /** Paneles abiertos que no entran a la vista: su cubo queda marcado. */
  behind: readonly PaneId[];
  /** El que necesita a la persona (la Bóveda, si piden una clave): su cubo late, y por qué. */
  asking?: { pane: PaneId; reason: string } | null;
  onOpen: (pane: PaneId) => void;
  onResize: (event: React.PointerEvent, handle: ArgosHandle) => void;
  onResetSize: (handle: ArgosHandle) => void;
}) {
  const openPanes = new Set(layout.nodes.filter((node) => node.open).map((node) => node.pane));
  return (
    <>
      <svg aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" fill="none" strokeLinecap="round" strokeLinejoin="round">
        {layout.cables.map(({ pane, d, from, to }) => {
          const on = openPanes.has(pane);
          return (
            <g key={pane} data-argos-cable={pane} data-on={on ? "" : undefined}>
              <path d={d} stroke={on ? color : "var(--color-divider)"} strokeWidth={on ? 2 : 1} />
              {on && working && <path d={d} className="argos-pulse" stroke="var(--color-ink)" strokeWidth={3} />}
              {on && [from, to].map((end, i) => <circle key={i} cx={end.x} cy={end.y} r={5} fill={color} />)}
            </g>
          );
        })}
      </svg>
      {layout.nodes
        .filter((node) => !node.open)
        .map(({ pane, rect }) => {
          const { label, icon } = PANE_META[pane];
          const waiting = behind.includes(pane);
          const asks = asking?.pane === pane ? asking.reason : null;
          return (
            <button
              key={pane}
              type="button"
              data-argos-cube={pane}
              aria-label={`${waiting ? "Traer" : "Abrir"} ${label}${asks ? `: ${asks}` : ""}`}
              title={asks ?? label}
              onClick={() => onOpen(pane)}
              style={{ ...rectStyle(rect), ...(waiting || asks ? { color } : undefined), ...(asks ? { boxShadow: `0 0 0 2px ${color}` } : undefined) }}
              className={`keycap absolute flex items-center justify-center rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [&_svg]:h-[22px] [&_svg]:w-[22px] ${
                waiting || asks ? "" : "text-ink-muted hover:text-ink"
              } ${asks ? "argos-asks" : ""
              }`}
            >
              {icon}
            </button>
          );
        })}
      {layout.handles.map((handle, i) => (
        <div
          key={i}
          role="separator"
          aria-orientation={handle.axis === "x" ? "vertical" : "horizontal"}
          data-argos-handle={handle.key}
          title="Arrastrá para cambiar el tamaño; doble clic lo deja como estaba"
          onPointerDown={(event) => onResize(event, handle)}
          onDoubleClick={() => onResetSize(handle)}
          style={{ ...rectStyle(handle.rect), color }}
          className={`absolute z-10 touch-none rounded-full transition-colors hover:bg-current ${handle.axis === "x" ? "cursor-col-resize" : "cursor-row-resize"}`}
        />
      ))}
    </>
  );
}
