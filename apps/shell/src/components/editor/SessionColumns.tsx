import { Fragment, useCallback, useRef, useState, type ReactNode } from 'react';
import { IconLayoutColumns } from '@tabler/icons-react';

import { SplitHandle } from './SplitHandle';
import { SESSION_DRAG_TYPE } from './sessionDrag';

export interface SessionColumn {
  id: string;
  /** La columna; `onPanelOpenChange` le avisa si abrió paneles (entonces pide el doble de ancho). */
  render: (onPanelOpenChange: (open: boolean) => void) => ReactNode;
}

/**
 * Lo mínimo que se le deja a una columna: 360 px si entran, si no lo que toque repartiendo la fila,
 * hasta 260 (con la ventana a 1280 px tres sesiones no entraban y la fila se desplazaba
 * de costado). Más angosta que 640, una columna pone sus paneles debajo del chat.
 */
export function minColumnWidth(count: number): string {
  return `max(${FLOOR_COLUMN}px, min(${MIN_COLUMN}px, calc(100% / ${Math.max(1, count)} - 2px)))`;
}
const MIN_COLUMN = 360;
const FLOOR_COLUMN = 260;
const MIN_FACTOR = 0.35;

/**
 * Las sesiones de Código lado a lado, como Claude: cada una en su columna, de anchos
 * parejos y arrastrables desde la línea entre ellas. Una columna con paneles abiertos pesa el doble.
 * Si no entran con sus mínimos, la fila se desplaza de costado en vez de aplastarlas. Arrastrar una
 * sesión de la lista y soltarla acá la abre al lado (`onDropSession`).
 */
export function SessionColumns({
  columns,
  onDropSession,
}: {
  columns: SessionColumn[];
  onDropSession?: (id: string) => void;
}) {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [wide, setWide] = useState<Record<string, boolean>>({});
  // Lo que se arrastró a mano, como multiplicador del peso base de cada columna.
  const [factor, setFactor] = useState<Record<string, number>>({});
  const [dragging, setDragging] = useState<number | null>(null);
  const [dropping, setDropping] = useState(false);
  // La última columna en la que se tocó o escribió: con varias, su marco va en el color de los
  // ojos para que se vea dónde se está.
  const [focusedId, setFocusedId] = useState<string | null>(null);

  const panelChange = useRef(new Map<string, (open: boolean) => void>());
  const onPanelOpenChange = useCallback((id: string) => {
    let handler = panelChange.current.get(id);
    if (!handler) {
      handler = (open: boolean) => setWide((prev) => (prev[id] === open ? prev : { ...prev, [id]: open }));
      panelChange.current.set(id, handler);
    }
    return handler;
  }, []);

  const weightOf = (id: string) => (wide[id] ? 2 : 1) * (factor[id] ?? 1);

  const startDrag = (index: number, event: React.PointerEvent<HTMLDivElement>) => {
    const row = rowRef.current;
    const left = columns[index];
    const right = columns[index + 1];
    if (!row || !left || !right) return;
    event.preventDefault();
    const total = columns.reduce((sum, column) => sum + weightOf(column.id), 0);
    const pxPerWeight = row.getBoundingClientRect().width / total;
    const startX = event.clientX;
    const base = { left: weightOf(left.id), right: weightOf(right.id) };
    const unit = { left: wide[left.id] ? 2 : 1, right: wide[right.id] ? 2 : 1 };
    setDragging(index);
    const move = (moveEvent: PointerEvent) => {
      const delta = (moveEvent.clientX - startX) / pxPerWeight;
      const nextLeft = Math.max(MIN_FACTOR * unit.left, base.left + delta);
      const nextRight = Math.max(MIN_FACTOR * unit.right, base.right - delta);
      setFactor((prev) => ({ ...prev, [left.id]: nextLeft / unit.left, [right.id]: nextRight / unit.right }));
    };
    const stop = () => {
      setDragging(null);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  };

  const accepts = (event: React.DragEvent) => Boolean(onDropSession) && event.dataTransfer.types.includes(SESSION_DRAG_TYPE);

  return (
    <div
      ref={rowRef}
      data-session-columns
      className="relative flex min-h-0 flex-1 flex-row overflow-x-auto"
      onDragOver={(event) => {
        if (!accepts(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setDropping(true);
      }}
      onDragLeave={(event) => {
        if (!rowRef.current?.contains(event.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={(event) => {
        if (!accepts(event)) return;
        event.preventDefault();
        setDropping(false);
        const id = event.dataTransfer.getData(SESSION_DRAG_TYPE);
        if (id) onDropSession?.(id);
      }}
    >
      {columns.map((column, index) => (
        <Fragment key={column.id}>
          {index > 0 && (
            <SplitHandle onPointerDown={(event) => startDrag(index - 1, event)} dragging={dragging === index - 1} />
          )}
          <div
            data-session-column={column.id}
            data-focused={columns.length > 1 && focusedId === column.id ? '' : undefined}
            data-behind={columns.length > 1 && focusedId !== null && focusedId !== column.id ? '' : undefined}
            onFocusCapture={() => setFocusedId(column.id)}
            onPointerDownCapture={() => setFocusedId(column.id)}
            style={{ flex: `${weightOf(column.id)} 1 0px`, minWidth: minColumnWidth(columns.length) }}
            className="relative flex min-h-0 flex-col"
          >
            {column.render(onPanelOpenChange(column.id))}
          </div>
        </Fragment>
      ))}
      {dropping && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 right-0 flex w-1/3 max-w-sm items-center justify-center bg-surface-raised/85 text-sm text-ink-soft"
        >
          <span className="flex items-center gap-2">
            <IconLayoutColumns size={18} stroke={1.75} />
            Soltá para abrirla al lado
          </span>
        </div>
      )}
    </div>
  );
}
