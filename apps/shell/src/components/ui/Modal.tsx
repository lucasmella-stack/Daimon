// Inspirado en Create menu de bencho.dev (MIT, © 2026 Lorenzo Cabra).
//
// Los modales y las hojas (Ajustes, asistencia, radar, corrección, confirmación)
// tenían cada uno su velo, su panel y su forma de abrir; abrir cualquiera se
// sentía distinto según dónde viviera. Esta pieza fija una sola: el velo entra
// con opacidad y el panel con UN solo movimiento de 480ms
// `cubic-bezier(0.22,1,0.36,1)`, sin overshoot, como la expansión de Create
// menu. Un rebote pasado del tamaño hace temblar las esquinas y abarata el
// control. `variant="sheet"` sube desde abajo con cabecera fija y scroll
// interno; `variant="center"` entra con scale 0.96→1. Se anuncia `aria-modal`
// y por eso sostiene el foco: lo mete adentro, no deja que el Tab se escape al
// fondo y lo devuelve a quien lo abrió. Con `prefers-reduced-motion` no hay
// animación.
import {
  useEffect,
  useId,
  useRef,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "framer-motion";
import { IconX } from "@tabler/icons-react";

import { HelpHint } from "./HelpHint";
import { FOCUS_RING } from "./panel";

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  /** Título del panel; nombra el diálogo (`aria-labelledby`). */
  title: string;
  /** Texto chico bajo el título. */
  description?: ReactNode;
  /** Explicación del panel: va en el «?» al lado del título, no escrita en el cuerpo. */
  help?: string;
  children: ReactNode;
  /** Acciones al pie, fijas bajo el cuerpo con scroll. */
  footer?: ReactNode;
  /** `xl`: panel grande de alto fijo, para contenido con navegación propia (Ajustes). */
  size?: "sm" | "md" | "lg" | "xl";
  /** `center` es un panel flotante; `sheet` sube desde el borde inferior. */
  variant?: "center" | "sheet";
  /** Control que recibe el foco al abrir; por defecto, el propio panel. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Si el clic en el velo cierra. `true` por defecto. */
  closeOnOverlay?: boolean;
  /** Cuerpo sin padding ni scroll propio: el contenido reparte el espacio (p. ej. barra lateral + sección). */
  bleed?: boolean;
}

// Apertura en UN solo movimiento, sin rebote: la misma curva del Create menu.
const OPEN_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];
const OPEN_DURATION = 0.48;

/** Lo que el Tab puede alcanzar adentro del panel, en el orden en que lo alcanza. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusables(dialog: HTMLElement | null): HTMLElement[] {
  if (!dialog) return [];
  return Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
}

const WIDTHS = {
  center: { sm: "max-w-xs", md: "max-w-md", lg: "max-w-lg", xl: "max-w-4xl h-[min(680px,85vh)]" },
  sheet: { sm: "max-w-md", md: "max-w-lg", lg: "max-w-2xl", xl: "max-w-4xl" },
} as const;

export function Modal({
  open,
  onClose,
  title,
  help,
  description,
  children,
  footer,
  size = "md",
  variant = "center",
  initialFocusRef,
  closeOnOverlay = true,
  bleed = false,
}: ModalProps): JSX.Element {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const reduceMotion = useReducedMotion();
  const titleId = useId();
  const descriptionId = useId();

  // Cierra con Escape mientras está abierto. Va en `window` para que alcance
  // aunque el foco quede fuera del panel un instante.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, open]);

  // El foco entra al abrir (al control pedido, o al panel para que el lector
  // de pantalla lea el diálogo entero) y vuelve a quien lo abrió al cerrar.
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    (initialFocusRef?.current ?? dialogRef.current)?.focus();
    return () => previous?.focus();
  }, [initialFocusRef, open]);

  // Bloquea el scroll del fondo mientras hay un modal encima; lo devuelve a su
  // valor previo al cerrar.
  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  // La trampa del Tab: sólo hace falta en los bordes; adentro el orden natural
  // del navegador ya alcanza.
  const trapTab = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") return;
    const reachable = focusables(dialogRef.current);
    if (reachable.length === 0) {
      event.preventDefault();
      return;
    }
    const first = reachable[0]!;
    const last = reachable[reachable.length - 1]!;
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === dialogRef.current)) {
      event.preventDefault();
      last.focus();
      return;
    }
    if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const enter = variant === "sheet" ? { opacity: 0, y: 24 } : { opacity: 0, scale: 0.96 };
  const shown = variant === "sheet" ? { opacity: 1, y: 0 } : { opacity: 1, scale: 1 };

  return createPortal(
    <AnimatePresence>
      {open && (
        <ModalLayer
          key="modal"
          className={`fixed inset-0 z-50 flex justify-center ${
            variant === "sheet" ? "items-end" : "items-center p-4"
          }`}
          duration={reduceMotion ? 0 : OPEN_DURATION}
        >
          <div
            aria-hidden="true"
            data-testid="modal-overlay"
            onClick={closeOnOverlay ? onClose : undefined}
            className="absolute inset-0 bg-black/40"
          />
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={description ? descriptionId : undefined}
            tabIndex={-1}
            onKeyDown={trapTab}
            initial={reduceMotion ? false : enter}
            animate={shown}
            exit={reduceMotion ? { opacity: 0 } : enter}
            transition={{ duration: reduceMotion ? 0 : OPEN_DURATION, ease: OPEN_EASE }}
            className={`relative z-10 flex w-full flex-col overflow-hidden border border-edge bg-surface-raised ${WIDTHS[variant][size]} ${
              variant === "sheet"
                ? "max-h-[88vh] rounded-t-2xl border-b-0"
                : "max-h-[85vh] rounded-2xl"
            }`}
          >
            <header className="flex shrink-0 items-start justify-between gap-4 border-b border-edge px-5 py-4">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <h2 id={titleId} className="text-base font-medium text-ink">
                    {title}
                  </h2>
                  {help && <HelpHint label={title}>{help}</HelpHint>}
                </div>
                {description && (
                  <p id={descriptionId} className="mt-0.5 text-xs text-ink-muted">
                    {description}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label={`Cerrar ${title}`}
                className={`press flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ink-muted hover:bg-field hover:text-ink ${FOCUS_RING}`}
              >
                <IconX size={16} aria-hidden />
              </button>
            </header>
            <div className={`min-h-0 flex-1 ${bleed ? "flex overflow-hidden" : "overflow-y-auto px-5 py-4"}`}>{children}</div>
            {footer !== undefined && (
              <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-edge px-5 py-3">
                {footer}
              </footer>
            )}
          </motion.div>
        </ModalLayer>
      )}
    </AnimatePresence>,
    document.body,
  );
}

/**
 * La capa que cubre la ventana. Mientras sale ya no recibe clics («no responde a clics»
 * después de cambiar el tema). En la app (WebKitGTK), con la ventana tapada o recién repintada por el
 * tema, la salida a veces no termina: el modal quedaba montado con opacidad 0 encima de todo y se
 * comía cada clic. Saliendo, deja pasar los clics aunque tarde o nunca se desmonte.
 */
function ModalLayer({ className, duration, children }: { className: string; duration: number; children: ReactNode }) {
  const isPresent = useIsPresent();
  return (
    <motion.div
      data-modal-layer={isPresent ? "open" : "closing"}
      className={`${className} ${isPresent ? "" : "pointer-events-none"}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration, ease: OPEN_EASE }}
    >
      {children}
    </motion.div>
  );
}
