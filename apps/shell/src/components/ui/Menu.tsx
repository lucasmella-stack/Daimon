// Inspirado en Create menu de bencho.dev (MIT, © 2026 Lorenzo Cabra).
//
// Por qué: los menús de acción del shell (el `+`, el historial, las sesiones,
// el usuario…) repetían la misma lista de opciones con teclado y resaltado
// propios. Esta pieza la unifica y va DENTRO de `Popover`, que se encarga del
// portal, la posición y el cierre; `Menu` sólo pinta las filas y las navega.
// Toma del original las filas escalonadas (70 + i·38 ms, en CSS: `.menu-row-in`) y, sobre todo, el
// resaltado como UNA sola forma que viaja entre filas (`layoutId`) y sólo se
// estira (`scaleY 1.16`) al pasar de una fila a otra, no al llegar desde
// fuera. Sin fondo propio por fila: el realce lo pinta esa forma compartida.
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { IconCheck, IconChevronRight } from "@tabler/icons-react";
import { motion, useReducedMotion } from "framer-motion";

import { FOCUS_RING } from "./panel";

/** Apertura en UN solo movimiento, sin rebote: la curva de Create menu. */
const MENU_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];
const STRETCH_IN: [number, number, number, number] = [0.3, 1, 0.4, 1];
const STRETCH_OUT: [number, number, number, number] = [0.3, 0.9, 0.4, 1];
const STRETCH_MS = 120;
/** Cuánto recuerda el typeahead lo que se escribió. */
const TYPEAHEAD_MS = 500;

/**
 * Las filas entran detrás de la carcasa, escalonadas: 70 + i·38 ms. La animación es
 * de CSS (`.menu-row-in`, sin movimiento si se pidió menos movimiento): con framer,
 * cada fila repetía su entrada al terminarla y el desplegable pestañeaba.
 */
const rowDelay = (index: number) => `${70 + index * 38}ms`;

export interface MenuItem {
  id: string;
  label: string;
  hint?: string;
  icon?: ReactNode;
  disabled?: boolean;
  /** Acción destructiva: se pinta en rojo. */
  danger?: boolean;
  /** La acción que crea algo nuevo (p. ej. «Crear rama nueva…»): se pinta en el color de los repos. */
  accent?: boolean;
  /** Opción de una elección (p. ej. el modo): la fila se anuncia como radio y la elegida lleva ✓. */
  checked?: boolean;
  /** Tecla que la elige con el menú abierto; se muestra a la derecha. */
  shortcut?: string;
  /** Título de un grupo nuevo que arranca en esta fila (p. ej. "Conexiones"). */
  section?: string;
  /** Una línea la separa de la fila anterior, sin título (p. ej. Eliminar, al pie). */
  divider?: boolean;
  /**
   * Opciones que se abren al costado (como "Abrir en" de Claude): la fila no
   * elige, abre. Con el mouse al pasar, con el teclado con → o Enter.
   */
  submenu?: MenuItem[];
  onSelect: () => void;
}

export interface MenuProps {
  items: MenuItem[];
  /** Se llama al elegir una fila (después de `onSelect`), para que el Popover cierre. */
  onClose: () => void;
  "aria-label"?: string;
  /** Ancho del menú; sin descripciones por fila alcanza con menos. */
  className?: string;
  /** Toma el foco al montarse (un submenú abierto con el mouse no se lo saca al menú). */
  autoFocus?: boolean;
  /** En un submenú: ← vuelve al menú de afuera. */
  onBack?: () => void;
  /**
   * Con ↓ en la última fila o ↑ en la primera: el foco sigue en lo que viene al lado (otro menú,
   * un buscador). Sin esto las flechas se quedan en el borde, como siempre.
   */
  onLeave?: (direction: 1 | -1) => void;
}

/** Índice de la primera (o última) fila habilitada; -1 si no hay. */
function edgeEnabled(items: MenuItem[], from: "first" | "last"): number {
  if (from === "first") return items.findIndex((item) => !item.disabled);
  for (let i = items.length - 1; i >= 0; i--) if (!items[i]?.disabled) return i;
  return -1;
}

/** La fila habilitada siguiente (o anterior); sin ninguna activa, arranca de un extremo. */
function stepEnabled(items: MenuItem[], from: number, delta: 1 | -1): number {
  if (from < 0) return edgeEnabled(items, delta > 0 ? "first" : "last");
  for (let i = from + delta; i >= 0 && i < items.length; i += delta) {
    if (!items[i]?.disabled) return i;
  }
  return from;
}

type KeyAction =
  | { kind: "move"; to: (active: number) => number }
  | { kind: "choose"; index: number }
  | { kind: "close" }
  | { kind: "back" }
  | { kind: "type"; char: string };

/** Qué hace una tecla con el menú abierto; null si no le toca al menú. */
function keyAction(key: string, items: MenuItem[], active: number): KeyAction | null {
  switch (key) {
    case "ArrowDown":
      return { kind: "move", to: (prev) => stepEnabled(items, prev, 1) };
    case "ArrowUp":
      return { kind: "move", to: (prev) => stepEnabled(items, prev, -1) };
    case "Home":
      return { kind: "move", to: () => edgeEnabled(items, "first") };
    case "End":
      return { kind: "move", to: () => edgeEnabled(items, "last") };
    case "Enter":
    case " ":
      return { kind: "choose", index: active };
    case "ArrowRight":
      return items[active]?.submenu ? { kind: "choose", index: active } : null;
    case "ArrowLeft":
      return { kind: "back" };
    case "Tab":
      // El menú no atrapa el foco: Tab lo cierra y sigue el recorrido normal.
      return { kind: "close" };
  }
  // Un atajo (el número del modo) elige directo; si no, typeahead.
  const byShortcut = items.findIndex((item) => item.shortcut === key && !item.disabled);
  if (byShortcut >= 0) return { kind: "choose", index: byShortcut };
  return key.length === 1 ? { kind: "type", char: key } : null;
}

/** Escribir letras salta a la primera opción que empiece así (medio segundo de memoria). */
function useTypeahead(items: MenuItem[], setActive: (index: number) => void) {
  const buffer = useRef("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return (char: string) => {
    buffer.current += char.toLowerCase();
    const needle = buffer.current;
    const found = items.findIndex((item) => !item.disabled && item.label.toLowerCase().startsWith(needle));
    if (found >= 0) setActive(found);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      buffer.current = "";
      timer.current = null;
    }, TYPEAHEAD_MS);
  };
}

/** El resaltado se estira sólo mientras viaja de una fila a otra. */
function useStretch(): [boolean, () => void] {
  const [stretching, setStretching] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const stretch = () => {
    setStretching(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      setStretching(false);
    }, STRETCH_MS);
  };
  return [stretching, stretch];
}

/**
 * Lista de acciones con semántica de menú. Se monta dentro de un `Popover`
 * (que ya se encarga del cierre exterior y de Escape) y toma el foco al
 * abrirse para que las flechas, Home/End, Enter y el typeahead lleguen acá.
 */
export function Menu({
  items,
  onClose,
  "aria-label": ariaLabel,
  className = "w-64",
  autoFocus = true,
  onBack,
  onLeave,
}: MenuProps) {
  const [active, setActive] = useState(-1);
  /** La fila cuyo submenú está abierto, y si se abrió con el teclado (el foco va adentro). */
  const [submenu, setSubmenu] = useState<{ index: number; focus: boolean } | null>(null);
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [stretching, stretch] = useStretch();
  const reduceMotion = useReducedMotion();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuId = useId();
  const highlightId = useId();
  const typeahead = useTypeahead(items, setActive);

  // El foco va al menú (no a una fila): las filas se señalan con
  // aria-activedescendant y el resaltado que viaja, como el original. Escape
  // burbujea al Popover, que lo cierra y devuelve el foco al ancla.
  useEffect(() => {
    if (autoFocus) rootRef.current?.focus();
  }, [autoFocus]);

  // En un menú con altura tope (el «+» del chat), la fila elegida con el teclado se trae a la vista.
  useEffect(() => {
    if (active >= 0) rowRefs.current[active]?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  const activate = (index: number) => {
    if (index === active) return;
    // Al llegar desde afuera (active < 0) no se estira.
    if (!reduceMotion && active >= 0 && index >= 0) stretch();
    setActive(index);
  };

  const choose = (index: number) => {
    const item = items[index];
    if (!item || item.disabled) return;
    if (item.submenu) {
      setSubmenu({ index, focus: true });
      return;
    }
    item.onSelect();
    onClose();
  };

  const closeSubmenu = () => {
    setSubmenu(null);
    rootRef.current?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const action = keyAction(event.key, items, active);
    if (!action) return;
    // Un submenú está adentro de este menú en React: sus teclas no le llegan al de afuera.
    event.stopPropagation();
    if (action.kind === "back") {
      if (onBack) {
        event.preventDefault();
        onBack();
      }
      return;
    }
    if (action.kind === "type") {
      typeahead(action.char);
      return;
    }
    if (action.kind === "close") {
      onClose();
      return;
    }
    event.preventDefault();
    if (action.kind === "move") {
      const arrow = event.key === "ArrowDown" || event.key === "ArrowUp";
      const direction = event.key === "ArrowDown" ? 1 : -1;
      if (onLeave && arrow && active >= 0 && action.to(active) === active) {
        setActive(-1);
        onLeave(direction);
        return;
      }
      setActive(action.to);
    } else choose(action.index);
  };

  return (
    <div
      ref={rootRef}
      role="menu"
      aria-label={ariaLabel}
      aria-activedescendant={active >= 0 ? `${menuId}-item-${active}` : undefined}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className={`${className} outline-none ${FOCUS_RING}`}
    >
      {items.map((item, index) => (
        <Fragment key={item.id}>
          {item.section && <MenuSection title={item.section} first={index === 0} />}
          {item.divider && !item.section && index > 0 && <div role="separator" className="my-1 border-t border-edge" />}
          <MenuRow
            id={`${menuId}-item-${index}`}
            item={item}
            index={index}
            highlight={index === active && !item.disabled}
            highlightId={highlightId}
            stretching={stretching}
            reduceMotion={!!reduceMotion}
            rowRef={(el) => {
              rowRefs.current[index] = el;
            }}
            expanded={submenu?.index === index}
            onChoose={() => choose(index)}
            onActivate={() => {
              if (item.disabled) return;
              activate(index);
              // Con el mouse, pasar por una fila abre su submenú y cierra el de otra.
              setSubmenu(item.submenu ? { index, focus: false } : null);
            }}
          />
        </Fragment>
      ))}
      {submenu && items[submenu.index]?.submenu && (
        <MenuSubmenu
          anchor={rowRefs.current[submenu.index] ?? null}
          label={items[submenu.index]!.label}
          items={items[submenu.index]!.submenu!}
          autoFocus={submenu.focus}
          onClose={onClose}
          onBack={closeSubmenu}
        />
      )}
    </div>
  );
}

/** Separación entre la fila y su submenú, y margen contra los bordes de la ventana. */
const SUBMENU_GAP = 4;
const SUBMENU_EDGE = 8;

/**
 * El submenú va en su propio portal: el panel del Popover recorta lo que se sale.
 * Se ubica a la derecha de la fila (o a la izquierda si no entra), alineado con
 * ella. `data-menu-submenu` le dice al Popover que un clic acá no es "afuera".
 */
function MenuSubmenu({
  anchor,
  label,
  items,
  autoFocus,
  onClose,
  onBack,
}: {
  anchor: HTMLElement | null;
  label: string;
  items: MenuItem[];
  autoFocus: boolean;
  onClose: () => void;
  onBack: () => void;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!anchor || !panel) return;
    const row = anchor.getBoundingClientRect();
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const right = row.right + SUBMENU_GAP;
    const left = right + width <= window.innerWidth - SUBMENU_EDGE ? right : Math.max(SUBMENU_EDGE, row.left - SUBMENU_GAP - width);
    const top = Math.min(Math.max(SUBMENU_EDGE, row.top - SUBMENU_GAP), Math.max(SUBMENU_EDGE, window.innerHeight - SUBMENU_EDGE - height));
    setPos({ left, top });
  }, [anchor]);

  return createPortal(
    <div
      ref={panelRef}
      data-menu-submenu=""
      style={{ left: pos?.left, top: pos?.top, visibility: pos ? "visible" : "hidden" }}
      className="fixed z-[71] w-max max-w-[calc(100vw-16px)] rounded-xl border border-edge bg-surface-raised p-1 shadow-lg"
    >
      <Menu items={items} onClose={onClose} aria-label={label} className="w-56" autoFocus={autoFocus} onBack={onBack} />
    </div>,
    document.body,
  );
}

/** El color de «crear algo nuevo»: el de los títulos de repo, que cambia con cada tema. */
const ACCENT = "text-(--color-repo-title)";

function rowTone(item: MenuItem): string {
  if (item.danger) return "text-red-400";
  if (item.accent) return ACCENT;
  return "text-ink";
}

function MenuSection({ title, first }: { title: string; first: boolean }) {
  return (
    <p
      role="presentation"
      className={`px-3 pb-1 text-2xs uppercase tracking-wide text-ink-faint ${first ? "pt-1" : "mt-1 border-t border-edge pt-2"}`}
    >
      {title}
    </p>
  );
}

interface MenuRowProps {
  id: string;
  item: MenuItem;
  index: number;
  rowRef: (el: HTMLButtonElement | null) => void;
  /** Su submenú está abierto. */
  expanded: boolean;
  /** Esta fila lleva el resaltado que viaja. */
  highlight: boolean;
  highlightId: string;
  stretching: boolean;
  reduceMotion: boolean;
  onChoose: () => void;
  onActivate: () => void;
}

function MenuRow({ id, item, index, rowRef, expanded, highlight, highlightId, stretching, reduceMotion, onChoose, onActivate }: MenuRowProps) {
  return (
    <button
      ref={rowRef}
      id={id}
      type="button"
      role={item.checked === undefined ? "menuitem" : "menuitemradio"}
      aria-checked={item.checked}
      aria-haspopup={item.submenu ? "menu" : undefined}
      aria-expanded={item.submenu ? expanded : undefined}
      aria-disabled={item.disabled || undefined}
      disabled={item.disabled}
      onClick={onChoose}
      onPointerEnter={onActivate}
      onFocus={onActivate}
      style={{ animationDelay: rowDelay(index) }}
      className={`menu-row-in press relative flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left ${
        item.disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer"
      } ${rowTone(item)} ${FOCUS_RING}`}
    >
      {highlight && <MenuHighlight layoutId={highlightId} stretching={stretching} reduceMotion={reduceMotion} />}
      {item.icon && (
        <span
          aria-hidden
          className={`relative z-10 flex h-5 w-5 shrink-0 items-center justify-center ${item.accent ? ACCENT : "text-ink-muted"}`}
        >
          {item.icon}
        </span>
      )}
      <span className="relative z-10 min-w-0 flex-1">
        {/* Una línea por fila: lo que no entra se corta y entero queda en el `title`. */}
        <span className="block truncate text-sm font-medium" title={item.label}>{item.label}</span>
        {item.hint && (
          <span className="block truncate text-2xs text-ink-faint" title={item.hint}>
            {item.hint}
          </span>
        )}
      </span>
      {item.submenu && (
        <span aria-hidden className="relative z-10 flex shrink-0 items-center text-ink-faint">
          <IconChevronRight size={14} stroke={2} />
        </span>
      )}
      {(item.checked || item.shortcut) && (
        <span aria-hidden className="relative z-10 flex shrink-0 items-center gap-2 text-xs text-ink-faint">
          {item.checked && <IconCheck size={15} stroke={2} className="text-ink" />}
          {item.shortcut}
        </span>
      )}
    </button>
  );
}

/** El resaltado es UNA sola forma que viaja entre filas (`layoutId`) y se estira al saltar. */
function MenuHighlight({ layoutId, stretching, reduceMotion }: { layoutId: string; stretching: boolean; reduceMotion: boolean }) {
  if (reduceMotion) {
    return <span aria-hidden data-highlight className="absolute inset-0 rounded-lg bg-edge" />;
  }
  const scale = {
    duration: stretching ? 0.11 : 0.3,
    ease: stretching ? STRETCH_IN : STRETCH_OUT,
  };
  return (
    <motion.span
      aria-hidden
      data-highlight
      layoutId={layoutId}
      animate={stretching ? { scaleX: 0.96, scaleY: 1.16 } : { scaleX: 1, scaleY: 1 }}
      transition={{ layout: { duration: 0.38, ease: MENU_EASE }, scaleX: scale, scaleY: scale }}
      className="absolute inset-0 rounded-lg bg-edge"
    />
  );
}

export interface MenuTriggerProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Nombre accesible del disparador. */
  label: string;
  open: boolean;
  /** Rota el icono 45° al abrir: el `+` que se vuelve `×`. */
  morphIcon?: boolean;
}

/**
 * Disparador de menú: botón con `press`, `aria-haspopup="menu"` y
 * `aria-expanded`. Con `morphIcon`, el icono gira 45° mientras está abierto,
 * con la misma curva de apertura.
 */
export function MenuTrigger({
  label,
  open,
  morphIcon = false,
  children,
  className = "",
  ...rest
}: MenuTriggerProps) {
  const reduceMotion = useReducedMotion();
  return (
    <button
      {...rest}
      type="button"
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={open}
      className={`press inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-edge hover:text-ink-soft disabled:pointer-events-none disabled:opacity-40 ${FOCUS_RING} ${className}`}
    >
      <motion.span
        aria-hidden
        animate={{ rotate: morphIcon && open && !reduceMotion ? 45 : 0 }}
        transition={reduceMotion ? { duration: 0 } : { duration: 0.48, ease: MENU_EASE }}
        className="flex items-center justify-center"
      >
        {children}
      </motion.span>
    </button>
  );
}
