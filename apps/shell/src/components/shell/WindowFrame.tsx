import { useEffect, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { currentMonitor, getCurrentWindow, PhysicalSize } from "@tauri-apps/api/window";
import { IconCopy, IconMinus, IconSquare, IconX } from "@tabler/icons-react";
import { isTauriRuntime } from "../../app/embeddedBrowser";
import { TitleBarEndSlotContext, TitleBarSlotContext } from "./titleBarSlot";

/**
 * La barra de arriba es de la app, no de GNOME (5/11/2026): la ventana de
 * escritorio nace sin decoraciones (`tauri.conf.json` y `open_in.rs`) y esto la reemplaza con
 * la misma pinta que el resto. Arrastrar desde un lugar vacío mueve la ventana, el doble click
 * la maximiza, y los tres botones de siempre quedan a la derecha.
 *
 * Sin decoraciones, en Wayland la ventana también pierde los bordes para cambiar el tamaño: los
 * dan los ocho tiradores de `ResizeEdges`, que le piden al sistema el arrastre de borde.
 *
 * Arrastre y tamaño van por la API (`startDragging`, `startResizeDragging`), no por
 * `data-tauri-drag-region`: en la pantallita esa marca no alcanzó para mover la ventana
 * (ver `useScreenDrag`).
 *
 * En el navegador la barra es la misma, con los mismos controles de la app, para que se vea igual
 * que el escritorio: sólo faltan lo que es de la ventana nativa (minimizar,
 * maximizar, cerrar, arrastrar y los bordes). En pantallas chicas no va: ahí manda la barra del
 * teléfono.
 */
export function WindowFrame({ title, children }: { title: string; children: ReactNode }) {
  // La app pone sus controles en este lugar de la barra (`TitleBarPortal`).
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  // Y la campanita de los avisos, a la derecha (`TitleBarEndPortal`).
  const [endSlot, setEndSlot] = useState<HTMLElement | null>(null);
  const native = isTauriRuntime();
  return (
    <div className="flex h-full w-full flex-col bg-surface">
      {native ? (
        <WindowTitleBar title={title} slotRef={setSlot} endSlotRef={setEndSlot} />
      ) : (
        <BrowserTitleBar title={title} slotRef={setSlot} endSlotRef={setEndSlot} />
      )}
      <TitleBarSlotContext.Provider value={slot}>
        <TitleBarEndSlotContext.Provider value={endSlot}>
          <div className="relative min-h-0 flex-1">{children}</div>
        </TitleBarEndSlotContext.Provider>
      </TitleBarSlotContext.Provider>
      {native && <ResizeEdges />}
    </div>
  );
}

const BAR_CLASS =
  "relative h-9 shrink-0 select-none items-center border-b border-edge bg-surface pl-2 text-ink-soft";
const SLOT_CLASS = "relative z-10 flex h-full min-w-0 items-center gap-1";

/** La barra en el navegador: el lugar de los controles de la app, sin nada de la ventana nativa. */
function BrowserTitleBar({
  title,
  slotRef,
  endSlotRef,
}: {
  title: string;
  slotRef: (el: HTMLElement | null) => void;
  endSlotRef: (el: HTMLElement | null) => void;
}) {
  return (
    <div role="banner" aria-label={title} className={`${BAR_CLASS} hidden md:flex`}>
      <div ref={slotRef} className={SLOT_CLASS} />
      <div className="min-w-0 flex-1" />
      <div ref={endSlotRef} className={`${SLOT_CLASS} pr-3`} />
    </div>
  );
}

function useMaximized(): boolean {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    const win = getCurrentWindow();
    let alive = true;
    const read = () =>
      void win
        .isMaximized()
        .then((value) => alive && setMaximized(value))
        .catch(() => undefined);
    read();
    const unlisten = win.onResized(read);
    return () => {
      alive = false;
      void unlisten.then((stop) => stop()).catch(() => undefined);
    };
  }, []);
  return maximized;
}

/** El tamaño al que vuelve una ventana que se achica desde «pantalla entera», en píxeles lógicos. */
const NORMAL_WIDTH = 1280;
const NORMAL_HEIGHT = 820;
/** Desde esta fracción del área de trabajo la ventana cuenta como «ocupa toda la pantalla». */
const FILLS_SCREEN = 0.95;

type Size = { width: number; height: number };

/**
 * Si la ventana ocupa toda la pantalla sin estar maximizada, el tamaño al que achicarla; si no, null.
 * 20/12: abría del tamaño de la pantalla y el sistema no la daba por maximizada. El cuadrado la
 * maximizaba sin cambio a la vista y al volver la dejaba igual: no había forma de achicarla.
 */
export function shrunkSize(window: Size, workArea: Size, scale: number): Size | null {
  const fills = window.width >= workArea.width * FILLS_SCREEN && window.height >= workArea.height * FILLS_SCREEN;
  if (!fills) return null;
  return {
    width: Math.round(Math.min(NORMAL_WIDTH * scale, workArea.width * 0.8)),
    height: Math.round(Math.min(NORMAL_HEIGHT * scale, workArea.height * 0.8)),
  };
}

async function toggleWindowSize(win: ReturnType<typeof getCurrentWindow>): Promise<void> {
  if (!(await win.isMaximized())) {
    const [size, monitor, scale] = await Promise.all([win.outerSize(), currentMonitor(), win.scaleFactor()]);
    const target = monitor ? shrunkSize(size, monitor.workArea.size, scale) : null;
    if (target) {
      await win.setSize(new PhysicalSize(target.width, target.height));
      await win.center();
      return;
    }
  }
  await win.toggleMaximize();
}

/** Que una promesa de la ventana falle (fuera de Tauri, sin permiso) no rompe nada: queda en la consola. */
function quiet(action: Promise<unknown>, what: string): void {
  void action.catch((error: unknown) => console.warn(`[daimon] ventana: no se pudo ${what}:`, error));
}

export function WindowTitleBar({
  title,
  slotRef,
  endSlotRef,
}: {
  title: string;
  slotRef?: (el: HTMLElement | null) => void;
  endSlotRef?: (el: HTMLElement | null) => void;
}) {
  const maximized = useMaximized();
  const win = getCurrentWindow();

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
    // El segundo click de un doble click también llega como pointerdown: ése maximiza y no arrastra.
    if (event.detail >= 2) quiet(toggleWindowSize(win), "maximizar");
    else quiet(win.startDragging(), "mover");
  };

  return (
    <div
      role="banner"
      aria-label={title}
      onPointerDown={onPointerDown}
      className={`${BAR_CLASS} flex`}
    >
      {/* Los controles de la app (plegar el costado, secciones, Nuevo, tema). */}
      <div ref={slotRef} className={SLOT_CLASS} />
      {/* Sin título a la vista, como Claude Desktop: lo vacío es para arrastrar. */}
      <div className="min-w-0 flex-1 self-stretch" />
      {/* La campanita de los avisos, al lado de minimizar. */}
      <div ref={endSlotRef} className={`${SLOT_CLASS} pr-1`} />
      <div className="relative z-10 flex h-full items-center gap-2 pr-3">
        <TitleButton label="Minimizar" onClick={() => quiet(win.minimize(), "minimizar")}>
          <IconMinus size={12} stroke={2} />
        </TitleButton>
        <TitleButton
          label={maximized ? "Restaurar" : "Maximizar"}
          onClick={() => quiet(toggleWindowSize(win), "maximizar")}
        >
          {maximized ? <IconCopy size={11} stroke={2} /> : <IconSquare size={10} stroke={2} />}
        </TitleButton>
        <TitleButton label="Cerrar" danger onClick={() => quiet(win.close(), "cerrar")}>
          <IconX size={12} stroke={2} />
        </TitleButton>
      </div>
    </div>
  );
}

function TitleButton({
  label,
  danger,
  onClick,
  children,
}: {
  label: string;
  danger?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`flex h-6 w-6 items-center justify-center rounded-full bg-field text-ink-faint transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ink-soft ${
        danger ? "hover:bg-rose-600 hover:text-white" : "hover:bg-edge hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}

/** El tipo no se exporta en @tauri-apps/api 2.11: se toma del método. */
type ResizeDirection = Parameters<ReturnType<typeof getCurrentWindow>["startResizeDragging"]>[0];

const EDGES: { direction: ResizeDirection; className: string }[] = [
  { direction: "North", className: "inset-x-2 top-0 h-1 cursor-n-resize" },
  { direction: "South", className: "inset-x-2 bottom-0 h-1 cursor-s-resize" },
  { direction: "West", className: "inset-y-2 left-0 w-1 cursor-w-resize" },
  { direction: "East", className: "inset-y-2 right-0 w-1 cursor-e-resize" },
  { direction: "NorthWest", className: "left-0 top-0 h-2 w-2 cursor-nw-resize" },
  { direction: "NorthEast", className: "right-0 top-0 h-2 w-2 cursor-ne-resize" },
  { direction: "SouthWest", className: "bottom-0 left-0 h-2 w-2 cursor-sw-resize" },
  { direction: "SouthEast", className: "bottom-0 right-0 h-2 w-2 cursor-se-resize" },
];

/** Los bordes para cambiar el tamaño. Maximizada no hay bordes que tirar. */
export function ResizeEdges() {
  const maximized = useMaximized();
  if (maximized) return null;
  return (
    <>
      {EDGES.map(({ direction, className }) => (
        <div
          key={direction}
          data-resize={direction}
          aria-hidden="true"
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            quiet(getCurrentWindow().startResizeDragging(direction), "cambiar el tamaño");
          }}
          className={`fixed z-[60] ${className}`}
        />
      ))}
    </>
  );
}
