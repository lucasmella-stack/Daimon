/**
 * Buscador del shell: una sola caja cuyo ANCHO es el estado. Sólida, sin borde y con la lupa adentro,
 * como la del desplegable de modelos; la del teléfono es igual.
 *
 * El porqué (en docs/guides/ui-standard.md, familia "Buscadores"): los cinco
 * buscadores de Daimon (misMEM, Módulos, editor, QuickOpen, extensiones)
 * dibujaban su propia caja y el estándar pide una sola pieza con el mismo
 * movimiento. La lupa vive a un margen FIJO del borde izquierdo, así no se
 * mueve cuando la caja cambia de ancho; al desplegarse (collapsible) el objeto
 * se comprime 90ms antes de crecer desde el centro con un muelle, el foco entra
 * con la expansión y el placeholder aparece en el último tercio. Es controlado:
 * el valor vive en el padre.
 *
 * Inspirado en Search (lupa a margen fijo) de bencho.dev (MIT, © 2026
 * Lorenzo Cabra).
 */
import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { IconSearch, IconX } from "@tabler/icons-react";

import { FOCUS_RING } from "./panel";

/** Dimensiones por tamaño: alto (=diámetro cerrado), lupa y su margen fijo. */
const SIZE_META = {
  sm: { height: 30, icon: 13, inset: 9 },
  md: { height: 36, icon: 15, inset: 11 },
} as const;

/** La pulsación comprime antes de crecer: algo que cede parece empujado. */
const PRESS_MS = 90;
/** Tope por defecto del ancho abierto; en collapsible se mide el contenedor. */
const OPEN_MAX = 100000;
/** Apertura sin rebote: la curva del Create menu. */
const OPEN_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

export interface SearchFieldProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** Enter envía el término actual. */
  onSubmit?: (value: string) => void;
  autoFocus?: boolean;
  size?: "sm" | "md";
  /** Cerrado es un círculo con la lupa; crece desde el centro al enfocar. */
  collapsible?: boolean;
  "aria-label": string;
  /** Atajo mostrado como `kbd` a la derecha (p. ej. "⌘K"). */
  shortcut?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  /** Antes que las teclas del buscador (flechas hacia una lista). */
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  "aria-controls"?: string;
  "aria-activedescendant"?: string;
}

export function SearchField({
  value,
  onChange,
  placeholder,
  onSubmit,
  autoFocus = false,
  size = "md",
  collapsible = false,
  "aria-label": ariaLabel,
  shortcut,
  inputRef: givenRef,
  onKeyDown,
  "aria-controls": ariaControls,
  "aria-activedescendant": ariaActive,
}: SearchFieldProps) {
  const reduceMotion = useReducedMotion();
  const [expanded, setExpanded] = useState(() => !collapsible || value.length > 0);
  const [pressing, setPressing] = useState(false);
  const [openWidth, setOpenWidth] = useState(OPEN_MAX);

  const ownRef = useRef<HTMLInputElement | null>(null);
  const inputRef = givenRef ?? ownRef;
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (pressTimer.current) clearTimeout(pressTimer.current);
    },
    [],
  );

  // El vacío sólo cierra si el foco ya no está dentro: Escape limpia y deja el
  // campo abierto; salir de él sin texto lo repliega.
  useEffect(() => {
    if (!collapsible) return;
    if (value.length > 0) {
      setExpanded(true);
      return;
    }
    if (document.activeElement !== inputRef.current) setExpanded(false);
  }, [collapsible, value, inputRef]);

  // El ancho abierto es el del contenedor, medido: así el muelle anima en px
  // (nunca mezcla unidades) y la caja llena lo que le den.
  useEffect(() => {
    if (!collapsible) return;
    const measure = () => {
      const width = wrapperRef.current?.getBoundingClientRect().width;
      if (width && width > 0) setOpenWidth(width);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [collapsible, expanded]);

  const open = () => {
    if (expanded || pressing) return;
    if (reduceMotion) {
      setExpanded(true);
      return;
    }
    setPressing(true);
    if (pressTimer.current) clearTimeout(pressTimer.current);
    pressTimer.current = setTimeout(() => {
      pressTimer.current = null;
      setPressing(false);
      setExpanded(true);
    }, PRESS_MS);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (event.key === "Escape") {
      if (value.length > 0) {
        // Frenar la propagación: Escape vacía el buscador, no cierra el panel
        // que lo contiene.
        event.preventDefault();
        event.stopPropagation();
        onChange("");
      }
      return;
    }
    if (event.key === "Enter" && onSubmit) {
      event.preventDefault();
      onSubmit(value);
    }
  };

  const meta = SIZE_META[size];
  const collapsed = collapsible && !expanded;
  const padLeft = meta.inset + meta.icon + 7;
  const padRight = value || shortcut ? 28 : meta.inset;

  return (
    <div ref={wrapperRef} className="flex w-full items-center justify-center">
      <motion.div
        data-part="search-box"
        data-collapsed={collapsed ? "true" : "false"}
        initial={false}
        animate={{
          maxWidth: collapsed ? meta.height : openWidth,
          scale: pressing && !reduceMotion ? 0.94 : 1,
        }}
        transition={{
          maxWidth: reduceMotion ? { duration: 0 } : { type: "spring", stiffness: 260, damping: 26 },
          scale: { duration: PRESS_MS / 1000, ease: OPEN_EASE },
        }}
        style={{ height: meta.height }}
        className="relative w-full overflow-hidden rounded-lg bg-field"
      >
        <IconSearch
          data-part="magnifier"
          aria-hidden
          size={meta.icon}
          stroke={1.75}
          style={{ left: meta.inset }}
          className="pointer-events-none absolute top-1/2 -translate-y-1/2 text-ink-faint"
        />

        <input
          ref={inputRef}
          type="search"
          role="searchbox"
          aria-label={ariaLabel}
          aria-controls={ariaControls}
          aria-activedescendant={ariaActive}
          autoComplete="off"
          spellCheck={false}
          value={value}
          placeholder={placeholder}
          autoFocus={autoFocus}
          onChange={(event) => onChange(event.target.value)}
          onFocus={() => {
            if (collapsible) open();
          }}
          onBlur={() => {
            if (collapsible && value.length === 0) setExpanded(false);
          }}
          onKeyDown={handleKeyDown}
          style={{ paddingLeft: padLeft, paddingRight: padRight }}
          // La equis propia del navegador va oculta y no con `appearance: none`: WebKitGTK la dibujaba igual, al lado de la nuestra.
          className={`h-full w-full min-w-0 rounded-lg bg-transparent ${size === "sm" ? "text-xs" : "text-sm"} text-ink outline-none [&::-webkit-search-cancel-button]:hidden placeholder:transition-opacity ${FOCUS_RING} ${
            expanded
              ? "placeholder:text-ink-faint placeholder:delay-150"
              : "placeholder:text-transparent placeholder:delay-0"
          }`}
        />

        {value ? (
          <button
            type="button"
            aria-label="Limpiar"
            // No robar el foco al pulsar: si el campo está colapsable, un blur
            // con el texto ya vacío lo replegaría antes de limpiar.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              onChange("");
              inputRef.current?.focus();
            }}
            className={`absolute right-2 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full text-ink-faint hover:bg-edge/60 hover:text-ink-soft ${FOCUS_RING}`}
          >
            <IconX size={13} stroke={2} aria-hidden />
          </button>
        ) : shortcut ? (
          <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-edge bg-surface-raised px-1.5 py-0.5 font-sans text-2xs text-ink-faint">
            {shortcut}
          </kbd>
        ) : null}
      </motion.div>
    </div>
  );
}
