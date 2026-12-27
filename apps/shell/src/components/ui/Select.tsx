// Inspirado en Create menu de bencho.dev (MIT, © 2026 Lorenzo Cabra).
//
// Toma del original: la pulsación que encoge antes de abrir, la apertura en un
// solo movimiento con ease-out-expo, las filas que entran escalonadas, el
// resaltado que viaja entre opciones como una sola forma (layoutId) y el
// cierre con pointerdown fuera de la caja visible del panel. Difiere en que el
// panel se despliega pegado al disparador (abajo o arriba según hueco) en vez
// de transformar la píldora, porque vive dentro de formularios.
import { useEffect, useId, useMemo, useRef, useState, type JSX, type UIEvent } from "react";
import { createPortal } from "react-dom";
import { motion, useReducedMotion } from "framer-motion";
import { IconCheck, IconChevronDown } from "@tabler/icons-react";

import { matchingOptions, optionDelay, PAGE, rangeAround, SEARCH_FROM } from "./selectList";
import { SearchField } from "./SearchField";

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  hint?: string;
  disabled?: boolean;
}

export interface SelectProps<T extends string> {
  value: T;
  options: SelectOption<T>[];
  onChange: (v: T) => void;
  "aria-label"?: string;
  id?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  size?: "sm" | "md";
}

// Apertura en UN solo movimiento, sin rebote: la misma curva del Create menu.
const OPEN_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

export function Select<T extends string>(props: SelectProps<T>): JSX.Element {
  const {
    value,
    options,
    onChange,
    "aria-label": ariaLabel,
    id,
    placeholder,
    disabled = false,
    className = "",
    size = "md",
  } = props;

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [openUp, setOpenUp] = useState(false);
  const [sinking, setSinking] = useState(false);
  const [panelMinWidth, setPanelMinWidth] = useState<number | undefined>(undefined);
  // El panel va en un portal con posición fija: dentro de Ajustes (un sheet
  // con scroll) un panel absoluto quedaba recortado por la cabecera.
  const [anchor, setAnchor] = useState<{ left: number; top: number; bottom: number } | null>(null);
  const [query, setQuery] = useState("");
  const [range, setRange] = useState({ start: 0, end: PAGE });
  const reduceMotion = useReducedMotion();

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Array<HTMLDivElement | null>>([]);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const sinkTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openedByPointer = useRef(false);
  const typeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typeBuffer = useRef("");

  const listboxId = useId();
  const highlightId = useId();
  const selectedIndex = options.findIndex((o) => o.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : null;
  const searchable = options.length > SEARCH_FROM;
  const visible = useMemo(() => matchingOptions(options, searchable ? query : ""), [options, query, searchable]);
  const shown = visible.slice(range.start, range.end);

  // Limpieza de temporizadores al desmontar: el de la pulsación y el del typeahead.
  useEffect(() => {
    return () => {
      if (sinkTimer.current) clearTimeout(sinkTimer.current);
      if (typeTimer.current) clearTimeout(typeTimer.current);
    };
  }, []);

  const enabledIn = (list: number[]) => list.filter((index) => !options[index]?.disabled);
  const firstEnabled = (list: number[] = visible) => enabledIn(list)[0] ?? -1;
  const lastEnabled = () => enabledIn(visible).at(-1) ?? -1;

  // La opción a la que se llega con el teclado se dibuja aunque esté fuera del tramo.
  const reveal = (index: number) => {
    const position = visible.indexOf(index);
    if (position < 0) return;
    setRange((current) => {
      if (position >= current.start && position < current.end) return current;
      if (position < current.start) return { start: position, end: current.end };
      return { start: current.start, end: Math.min(visible.length, position + 1) };
    });
  };

  const stepActive = (from: number, delta: 1 | -1): number => {
    let position = visible.indexOf(from) + delta;
    while (position >= 0 && position < visible.length) {
      const index = visible[position];
      if (index !== undefined && !options[index]?.disabled) return index;
      position += delta;
    }
    return from;
  };

  const moveActive = (next: number) => {
    reveal(next);
    setActive(next);
  };

  const search = (text: string) => {
    setQuery(text);
    const found = matchingOptions(options, text);
    setRange({ start: 0, end: PAGE });
    setActive(firstEnabled(found));
  };

  const measurePlacement = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) {
      setOpenUp(false);
      setPanelMinWidth(undefined);
      return;
    }
    // El panel mide ~40px por fila con tope de 18rem: si no entra abajo y sí
    // arriba, se despliega hacia arriba.
    const estimated = Math.min(options.length * 40 + 8, 288) + (searchable ? 44 : 0);
    setOpenUp(
      rect.bottom + estimated > window.innerHeight && rect.top - estimated >= 0,
    );
    setPanelMinWidth(rect.width || undefined);
    setAnchor({ left: rect.left, top: rect.top, bottom: rect.bottom });
  };

  const doOpen = () => {
    const currentOpt = selectedIndex >= 0 ? options[selectedIndex] : undefined;
    const current =
      currentOpt && !currentOpt.disabled ? selectedIndex : firstEnabled();
    setActive(current);
    setQuery("");
    setRange(rangeAround(Math.max(current, 0)));
    measurePlacement();
    setOpen(true);
  };

  const doClose = () => {
    setOpen(false);
    typeBuffer.current = "";
    if (typeTimer.current) {
      clearTimeout(typeTimer.current);
      typeTimer.current = null;
    }
  };

  const choose = (index: number) => {
    const opt = options[index];
    if (!opt || opt.disabled) return;
    onChange(opt.value);
    doClose();
    triggerRef.current?.focus();
  };

  // Cierre con pointerdown fuera de la caja VISIBLE del panel: se compara el
  // punto contra getBoundingClientRect (no contra contains()), igual que el
  // original. El listener solo vive mientras el panel está abierto.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const x = event.clientX;
      const y = event.clientY;
      const inside = (el: Element | null) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
      };
      // El disparador lo gestiona su propio clic (alternar): acá se ignora.
      if (inside(triggerRef.current)) return;
      if (!inside(panelRef.current)) setOpen(false);
    };
    // Fijo en pantalla, el panel no seguiría al disparador si algo scrollea
    // o cambia el tamaño: se cierra, como un <select> nativo.
    const onScroll = (event: Event) => {
      if (panelRef.current && event.target instanceof Node && panelRef.current.contains(event.target)) return;
      setOpen(false);
    };
    const onResize = () => setOpen(false);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  // Con buscador, abrir deja el cursor en él: se escribe directo lo que se busca.
  useEffect(() => {
    if (open && searchable) searchRef.current?.focus();
  }, [open, searchable]);

  // Al acercarse al final de lo dibujado se suman otras PAGE opciones.
  const onListScroll = (event: UIEvent<HTMLDivElement>) => {
    const list = event.currentTarget;
    if (list.scrollTop + list.clientHeight < list.scrollHeight - 160) return;
    setRange((current) =>
      current.end >= visible.length ? current : { ...current, end: current.end + PAGE },
    );
  };

  // La opción activa siempre queda a la vista dentro del panel con scroll.
  useEffect(() => {
    if (!open || active < 0) return;
    optionRefs.current[active]?.scrollIntoView?.({ block: "nearest" });
  }, [open, active]);

  // La pulsación encoge el disparador (scale 0.94 en 110ms) y la apertura
  // arranca a los 95ms, antes de que termine de encoger, como en el original.
  const onTriggerPointerDown = () => {
    if (disabled || open) return;
    setSinking(true);
    if (sinkTimer.current) clearTimeout(sinkTimer.current);
    sinkTimer.current = setTimeout(() => {
      sinkTimer.current = null;
      setSinking(false);
      openedByPointer.current = true;
      doOpen();
    }, 95);
  };

  const onTriggerClick = () => {
    if (disabled) return;
    // Si el pointerdown ya abrió el panel, este clic es su coletazo: se
    // consume sin alternar para no cerrarlo al instante.
    if (openedByPointer.current) {
      openedByPointer.current = false;
      return;
    }
    if (open) doClose();
    else doOpen();
  };

  const pushTypeahead = (char: string) => {
    typeBuffer.current += char.toLowerCase();
    const needle = typeBuffer.current;
    const found = options.findIndex(
      (o) => !o.disabled && o.label.toLowerCase().startsWith(needle),
    );
    if (found >= 0) setActive(found);
    if (typeTimer.current) clearTimeout(typeTimer.current);
    typeTimer.current = setTimeout(() => {
      typeBuffer.current = "";
      typeTimer.current = null;
    }, 500);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
        event.preventDefault();
        doOpen();
      }
      return;
    }
    // En el buscador, el espacio, Inicio, Fin y las letras escriben: no eligen ni saltan.
    const typing = event.target instanceof HTMLInputElement;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        moveActive(stepActive(active, 1));
        break;
      case "ArrowUp":
        event.preventDefault();
        moveActive(stepActive(active, -1));
        break;
      case "Home":
        if (typing) break;
        event.preventDefault();
        moveActive(firstEnabled());
        break;
      case "End":
        if (typing) break;
        event.preventDefault();
        setRange({ start: Math.max(0, visible.length - PAGE), end: visible.length });
        setActive(lastEnabled());
        break;
      case " ":
        if (typing) break;
        event.preventDefault();
        choose(active);
        break;
      case "Enter":
        event.preventDefault();
        choose(active);
        break;
      case "Escape":
        event.preventDefault();
        doClose();
        triggerRef.current?.focus();
        break;
      case "Tab":
        doClose();
        break;
      default:
        // Escribir letras salta a la primera opción que empiece así.
        if (!typing && event.key.length === 1 && event.key !== " ") pushTypeahead(event.key);
        break;
    }
  };

  const sizeClass = size === "sm" ? "px-2.5 py-1.5 text-xs" : "px-3 py-2 text-sm";
  const label = selected?.label ?? placeholder ?? "";

  return (
    <div className={`relative ${className}`}>
      <motion.button
        ref={triggerRef}
        type="button"
        id={id}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-label={ariaLabel && label ? `${ariaLabel}: ${label}` : ariaLabel}
        onPointerDown={onTriggerPointerDown}
        onClick={onTriggerClick}
        onKeyDown={onKeyDown}
        animate={{ scale: sinking && !reduceMotion ? 0.94 : 1 }}
        transition={
          sinking
            ? { duration: 0.11 }
            : { duration: 0.34, ease: OPEN_EASE }
        }
        className={`flex w-full items-center justify-between gap-2 rounded-lg bg-field text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40 ${sizeClass}`}
      >
        {/* La etiqueta mantiene opacidad 1 durante la pulsación. */}
        <span className="min-w-0 flex-1 truncate text-left opacity-100">
          {label}
        </span>
        <IconChevronDown
          size={size === "sm" ? 15 : 17}
          stroke={1.75}
          aria-hidden
          className={`shrink-0 text-ink-faint transition-transform duration-200 motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
        />
      </motion.button>

      {open && createPortal(
        <motion.div
          ref={panelRef}
          data-select-panel=""
          onKeyDown={onKeyDown}
          initial={{ opacity: 0, y: openUp ? 6 : -6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={
            reduceMotion ? { duration: 0 } : { duration: 0.48, ease: OPEN_EASE }
          }
          style={{
            minWidth: panelMinWidth,
            left: anchor?.left,
            ...(openUp
              ? { bottom: anchor ? window.innerHeight - anchor.top + 4 : undefined }
              : { top: anchor ? anchor.bottom + 4 : undefined }),
          }}
          // `w-max`: el ancho lo pone la opción más larga (con el del
          // disparador como mínimo); atado al disparador, "Claro" salía "Cl…".
          className={`fixed z-[70] flex w-max max-w-[22rem] flex-col rounded-xl border border-edge bg-surface-raised p-1 shadow-lg ${searchable ? "max-h-80" : "max-h-72"}`}
        >
          {searchable && (
            <div className="mb-1 shrink-0">
              <SearchField
                size={size === "sm" ? "sm" : "md"}
                inputRef={searchRef}
                value={query}
                onChange={search}
                aria-label="Buscar"
                aria-controls={listboxId}
                aria-activedescendant={active >= 0 ? `${listboxId}-opt-${active}` : undefined}
                placeholder="Buscar…"
              />
            </div>
          )}
          {range.start > 0 && (
            <button
              type="button"
              onClick={() => setRange((current) => ({ start: Math.max(0, current.start - PAGE), end: current.end }))}
              className="shrink-0 rounded-lg px-2.5 py-1 text-left text-xs text-ink-faint hover:text-ink"
            >
              Ver las {range.start} de arriba
            </button>
          )}
          {visible.length === 0 && <p className="px-2.5 py-2 text-xs text-ink-faint">Nada coincide.</p>}
          <div
            role="listbox"
            id={listboxId}
            aria-label={ariaLabel}
            aria-activedescendant={active >= 0 ? `${listboxId}-opt-${active}` : undefined}
            tabIndex={-1}
            onScroll={onListScroll}
            className="min-h-0 flex-1 overflow-y-auto"
          >
          {shown.map((i, position) => {
            const opt = options[i];
            if (!opt) return null;
            const isActive = i === active;
            const isSelected = opt.value === value;
            return (
              <motion.div
                key={opt.value}
                ref={(el) => {
                  optionRefs.current[i] = el;
                }}
                role="option"
                id={`${listboxId}-opt-${i}`}
                aria-selected={isSelected}
                aria-disabled={opt.disabled || undefined}
                onClick={() => choose(i)}
                onMouseMove={() => {
                  if (!opt.disabled && !isActive) setActive(i);
                }}
                initial={{ opacity: 0, x: -6 }}
                animate={{ opacity: 1, x: 0 }}
                transition={
                  reduceMotion
                    ? { duration: 0 }
                    : { delay: optionDelay(position), duration: 0.25, ease: OPEN_EASE }
                }
                className={`relative flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 ${size === "sm" ? "text-xs" : "text-sm"} text-ink ${
                  opt.disabled ? "cursor-not-allowed opacity-40" : ""
                }`}
              >
                {/* El resaltado es UNA sola forma que viaja entre opciones. */}
                {isActive && !opt.disabled &&
                  (reduceMotion ? (
                    <span
                      aria-hidden
                      className="absolute inset-0 rounded-lg bg-edge"
                    />
                  ) : (
                    <motion.span
                      aria-hidden
                      layoutId={highlightId}
                      transition={{ duration: 0.38, ease: OPEN_EASE }}
                      className="absolute inset-0 rounded-lg bg-edge"
                    />
                  ))}
                <span className="relative z-10 min-w-0 flex-1 truncate">
                  {opt.label}
                  {opt.hint && (
                    <span className="ml-2 text-xs text-ink-faint">{opt.hint}</span>
                  )}
                </span>
                {isSelected && (
                  <IconCheck
                    size={15}
                    stroke={2}
                    aria-hidden
                    className="relative z-10 shrink-0 text-ink-soft"
                  />
                )}
              </motion.div>
            );
          })}
          </div>
        </motion.div>,
        document.body,
      )}
    </div>
  );
}
