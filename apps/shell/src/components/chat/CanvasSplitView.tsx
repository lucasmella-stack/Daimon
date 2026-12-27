import { useEffect, useRef, useState, type ReactNode } from "react";

const SPLIT_MIN = 20;
const SPLIT_MAX = 75;
const SPLIT_KEY_STEP = 2;

/**
 * Resizable chat|side-panel split: chat width % persisted, dragged via the divider.
 * The grid template (minmax rows, min-w-0, overflow-hidden) keeps the canvas from
 * overflowing — do not loosen those classes.
 */
export function CanvasSplitView(
  { chat, side, sideExpanded = false, storageKey = "daimon_canvas_split", defaultChatPct = 38 }:
  {
    chat: ReactNode;
    side: ReactNode;
    sideExpanded?: boolean;
    /** Dónde se recuerda el reparto: cada clase de panel el suyo (las tareas van angostas). */
    storageKey?: string;
    defaultChatPct?: number;
  },
) {
  const splitRef = useRef<HTMLDivElement | null>(null);
  const [splitPct, setSplitPct] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem(storageKey));
      return v >= SPLIT_MIN && v <= SPLIT_MAX ? v : defaultChatPct;
    } catch {
      return defaultChatPct;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, String(Math.round(splitPct)));
    } catch {
      /* storage unavailable */
    }
  }, [splitPct, storageKey]);

  const moveSplitWithKeys = (e: React.KeyboardEvent) => {
    const step = e.key === "ArrowRight" ? SPLIT_KEY_STEP : e.key === "ArrowLeft" ? -SPLIT_KEY_STEP : 0;
    if (!step) return;
    e.preventDefault();
    setSplitPct((current) => Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, current + step)));
  };

  const startSplitDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const onMove = (ev: MouseEvent) => {
      const el = splitRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      setSplitPct(Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, pct)));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.userSelect = "";
    };
    document.body.style.userSelect = "none";
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // Expandido: se devuelve SOLO el panel, sin grilla. Ocultar el chat con
  // `hidden` dentro de la grilla fue un error mío: al sacar un ítem, los que
  // siguen se corren a las columnas de adelante — el canvas caía en una de 0px
  // y la ventana quedaba en negro.
  if (sideExpanded) {
    return <div data-split className="flex min-w-0 flex-1 flex-col overflow-hidden">{side}</div>;
  }

  return (
    <div
      ref={splitRef}
      data-split
      className="flex flex-1 min-h-0 flex-col md:grid md:grid-rows-[minmax(0,1fr)]"
      // El chat baja hasta 360px (antes 440): el canvas necesita lugar para que
      // un prototipo de escritorio se vea de verdad.
      // Expandido: el chat se pliega del todo y el canvas se queda con la
      // ventana entera. El porcentaje guardado NO se toca, así al volver
      // aparece donde lo habías dejado.
      style={{ gridTemplateColumns: `minmax(360px, ${splitPct}%) 10px minmax(0, 1fr)` }}
    >
      <div className="flex min-w-0 flex-col min-h-[40vh] md:min-h-0">{chat}</div>
      {/* Manija del divisor: 10px de ancho y una barrita visible al centro.
          Con 6px planos y del color del borde no se veía que fuera agarrable.
          Un separador con foco y valor es un control para ARIA; la regla no lo distingue. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Ancho del chat"
        aria-valuenow={Math.round(splitPct)}
        aria-valuemin={SPLIT_MIN}
        aria-valuemax={SPLIT_MAX}
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        onKeyDown={moveSplitWithKeys}
        onMouseDown={startSplitDrag}
        onDoubleClick={() => setSplitPct(38)}
        title="Arrastrá o usá las flechas para ajustar el ancho (doble clic: volver al centro)"
        className="group hidden md:flex cursor-col-resize items-center justify-center bg-edge transition hover:bg-(--color-brand)/35"
      >
        <span className="h-10 w-0.5 rounded-full bg-ink-faint/50 transition group-hover:bg-ink-soft" />
      </div>
      <div className="min-w-0 min-h-[50vh] overflow-hidden md:min-h-0">{side}</div>
    </div>
  );
}
