// Inspirado en Create menu de bencho.dev (MIT, © 2026 Lorenzo Cabra).
//
// Por qué: hoy cada menú del shell (el `+`, el modelo, el historial, las
// sesiones, el usuario) dibujaba su propio panel, su posición y su cierre.
// Esta pieza los unifica. Toma del original la apertura en UN solo movimiento
// de 480ms con ease-out-expo, desde la esquina del ancla y sin rebote (un
// rebote pasado del tamaño hace temblar las esquinas y abarata el control), y
// el cierre con pointerdown fuera de la caja VISIBLE del panel comparando el
// punto contra getBoundingClientRect, no contra contains(). Añade lo que el
// original no necesitaba porque su píldora vivía fija en pantalla: vuelta
// (flip) y límite (clamp) para que el panel NUNCA se salga del viewport — el
// `+` abría hacia arriba y su primera opción quedaba fuera.
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { motion, useReducedMotion } from "framer-motion";

export type PopoverPlacement = "top-start" | "top-end" | "bottom-start" | "bottom-end";

/** Separación entre el ancla y el panel. */
export const POPOVER_GAP = 6;
/** Margen mínimo del panel contra los bordes del viewport. */
export const POPOVER_EDGE = 8;
/** Apertura en UN solo movimiento, sin rebote: la curva de Create menu. */
export const POPOVER_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

/**
 * ¿Hace falta scroll? Se decide con la altura de LAYOUT del contenido, no con
 * `scrollHeight`: las filas de `Menu` entran subiendo 8px, y esa traslación
 * contaba como desborde — la barra de scroll aparecía ~370 ms y al irse el
 * panel perdía su ancho a mitad de la apertura (el "pestañeo" del + del chat).
 */
export function popoverNeedsScroll(contentHeight: number, innerHeight: number): boolean {
  return contentHeight > innerHeight + 0.5;
}

export interface RectLike {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface PopoverPosition {
  left: number;
  top: number;
  /** Placement efectivo tras la vuelta, para saber desde dónde nace el panel. */
  placement: PopoverPlacement;
  /** `transform-origin` en la esquina del ancla (formato `x y`). */
  transformOrigin: string;
}

/**
 * Posición del panel respecto del ancla: primero intenta el placement pedido,
 * si no entra se da vuelta al lado opuesto, y si tampoco entra se queda del
 * lado con más hueco. Después limita contra los bordes. Puro y sin DOM, para
 * poder probar todas las esquinas.
 */
export function computePopoverPosition({
  anchor,
  panelWidth,
  panelHeight,
  placement,
  viewportWidth,
  viewportHeight,
}: {
  anchor: RectLike;
  panelWidth: number;
  panelHeight: number;
  placement: PopoverPlacement;
  viewportWidth: number;
  viewportHeight: number;
}): PopoverPosition {
  const wantTop = placement.startsWith("top");
  const isStart = placement.endsWith("start");

  const spaceAbove = anchor.top - POPOVER_EDGE;
  const spaceBelow = viewportHeight - anchor.bottom - POPOVER_EDGE;
  const needed = panelHeight + POPOVER_GAP;

  // Se prefiere el lado pedido si entra; si no, el opuesto si entra; si
  // ninguno entra, el que más hueco tenga (y el clamp hará el resto).
  const onTop = wantTop
    ? spaceAbove >= needed || spaceAbove >= spaceBelow
    : !(spaceBelow >= needed || spaceBelow >= spaceAbove);

  const effectivePlacement: PopoverPlacement = `${onTop ? "top" : "bottom"}-${
    isStart ? "start" : "end"
  }`;

  let top = onTop ? anchor.top - POPOVER_GAP - panelHeight : anchor.bottom + POPOVER_GAP;
  const maxTop = Math.max(POPOVER_EDGE, viewportHeight - POPOVER_EDGE - panelHeight);
  top = Math.min(Math.max(top, POPOVER_EDGE), maxTop);

  let left = isStart ? anchor.left : anchor.right - panelWidth;
  const maxLeft = Math.max(POPOVER_EDGE, viewportWidth - POPOVER_EDGE - panelWidth);
  left = Math.min(Math.max(left, POPOVER_EDGE), maxLeft);

  // El origen es la esquina del panel más cercana al ancla: si el panel va
  // arriba, nace desde su borde inferior; si va abajo, desde el superior.
  const horizontal = isStart ? "left" : "right";
  const vertical = onTop ? "bottom" : "top";
  return {
    left,
    top,
    placement: effectivePlacement,
    transformOrigin: `${horizontal} ${vertical}`,
  };
}

export interface PopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Elemento al que se ancla el panel (el disparador del menú). */
  anchorRef: RefObject<HTMLElement | null>;
  placement?: PopoverPlacement;
  children: ReactNode;
  /** `dialog` para contenido suelto; se omite cuando el hijo ya marca su rol. */
  role?: string;
  "aria-label"?: string;
  /** Sin borde: el panel se recorta sólo por su color (el desplegable de modelos). */
  borderless?: boolean;
}

/**
 * Panel flotante anclado a un disparador. Portal a `body` con posición fija,
 * vuelta y clamp; se cierra al pulsar fuera, con Escape (devolviendo el foco
 * al ancla), al scrollear y al redimensionar. El contenido decide su rol
 * (`Menu` pone `role="menu"`); acá sólo se anima y se ubica.
 */
export function Popover({
  open,
  onOpenChange,
  anchorRef,
  placement = "bottom-start",
  children,
  role,
  "aria-label": ariaLabel,
  borderless = false,
}: PopoverProps) {
  const [pos, setPos] = useState<PopoverPosition | null>(null);
  const [scrollable, setScrollable] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const reduceMotion = useReducedMotion();

  // Se mide en el layout effect: entra antes de pintar, así el panel nunca
  // aparece un frame en la posición vieja ni con el tamaño sin calcular.
  useLayoutEffect(() => {
    if (!open) return;
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!anchor || !panel) return;
    const measure = () => {
      const { paddingTop, paddingBottom } = getComputedStyle(panel);
      const inner = panel.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom);
      setScrollable(popoverNeedsScroll(contentRef.current?.offsetHeight ?? 0, inner));
      // offsetWidth/Height y NO getBoundingClientRect: en este momento el panel
      // arranca su apertura a escala 0.9, y la caja escalada medía un 10% menos.
      // Con esa altura el clamp dejaba el menú del + saliendo 21px por abajo.
      setPos(
        computePopoverPosition({
          anchor: anchor.getBoundingClientRect(),
          panelWidth: panel.offsetWidth,
          panelHeight: panel.offsetHeight,
          placement,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
        }),
      );
    };
    measure();
    // Si el contenido cambia de tamaño con el panel abierto (el selector de
    // modelo al pasar de Local a Nube cambia de lista y de ancho), se vuelve a
    // ubicar: antes quedaba clavado donde abrió, despegado del botón o encima
    // de él, y el "dropdown" del editor parecía saltar.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    if (contentRef.current) observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, [open, placement, anchorRef]);

  useEffect(() => {
    if (!open) return;

    // El pointerdown se compara contra la caja VISIBLE (getBoundingClientRect),
    // no contra contains(): así un hijo que desborda no cuenta como "dentro".
    const onPointerDown = (event: PointerEvent) => {
      const x = event.clientX;
      const y = event.clientY;
      const inside = (el: Element | null) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
      };
      // El ancla se ignora: su propio clic alterna abierto/cerrado.
      if (inside(anchorRef.current)) return;
      // Un submenú de `Menu` vive en su propio portal, fuera del panel: es parte de este menú.
      if (event.target instanceof Element && event.target.closest("[data-menu-submenu]")) return;
      if (!inside(panelRef.current)) onOpenChange(false);
    };

    // Fijo en pantalla, el panel no seguiría al ancla si algo scrollea; se
    // cierra, como un <select> nativo. El scroll interno del panel no cuenta.
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && panelRef.current?.contains(target)) return;
      onOpenChange(false);
    };
    const onResize = () => onOpenChange(false);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onOpenChange(false);
      anchorRef.current?.focus();
    };

    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onOpenChange, anchorRef]);

  if (!open) return null;

  const style: CSSProperties = {
    left: pos?.left,
    top: pos?.top,
    transformOrigin: pos?.transformOrigin,
    visibility: pos ? "visible" : "hidden",
    overflowY: scrollable ? "auto" : "hidden",
  };

  return createPortal(
    <motion.div
      ref={panelRef}
      data-popover=""
      role={role}
      aria-label={ariaLabel}
      initial={reduceMotion ? false : { opacity: 0, scale: 0.92 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={reduceMotion ? { duration: 0 } : { duration: 0.48, ease: POPOVER_EASE }}
      style={style}
      className={`fixed z-[70] max-h-[calc(100vh-16px)] w-max max-w-[calc(100vw-16px)] rounded-xl border ${
        borderless ? "border-transparent" : "border-edge"
      } bg-(--color-popover) p-1 shadow-[0_12px_32px_-8px_rgb(0_0_0/0.55)]`}
    >
      <div ref={contentRef}>{children}</div>
    </motion.div>,
    document.body,
  );
}
