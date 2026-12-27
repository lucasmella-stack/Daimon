import { useEffect, useRef, useState } from "react";
import { IconChevronLeft, IconChevronRight, IconLayoutSidebar, IconMenu2 } from "@tabler/icons-react";
import type { ShellView } from "../ShellSidebar.js";
import { Menu } from "../ui/Menu.js";
import { Popover } from "../ui/Popover.js";
import { notify } from "../../app/notify.js";
import { setHelpOpen } from "../../hooks/useHelpOpen.js";
import { appMenuItems, type EditCommand } from "./appMenu.js";
import { useViewHistory } from "./viewHistory.js";

const ICON_BUTTON =
  "flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-faint transition hover:bg-field hover:text-ink-soft disabled:pointer-events-none disabled:opacity-35 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ink-soft";

/** Lo de la ventana nativa (salir, pantalla completa, versión): sólo existe dentro de Tauri. */
async function tauriWindow() {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow();
}

/**
 * Las acciones de Edición sobre lo que estaba enfocado antes de abrir el ☰: el menú se lleva el
 * foco, así que se devuelve antes. Pegar lee el portapapeles; si el sistema no lo deja, avisa.
 */
async function runEdit(command: EditCommand, target: Element | null) {
  if (target instanceof HTMLElement) target.focus();
  if (command === "paste") {
    try {
      const text = await navigator.clipboard.readText();
      document.execCommand("insertText", false, text);
    } catch {
      notify("Pegá con Ctrl+V: el sistema no deja leer el portapapeles desde el menú.", "info");
    }
    return;
  }
  document.execCommand(command);
}

/**
 * La barra de la ventana como la de Claude Desktop (5/11/2026 con la captura):
 * ☰ con el menú de la app (Archivo, Edición, Ver, Ir y Ayuda, como el de Claude),
 * plegar el costado, y atrás/adelante entre vistas.
 */
export function TitleBarControls({
  activeView,
  sidebarCollapsed,
  onToggleSidebar,
  onSelectView,
  onNewChat,
  onNewSession,
  editorTheme,
  onToggleTheme,
  onFontScale = () => {},
}: {
  activeView: ShellView;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onSelectView: (view: ShellView) => void;
  onNewChat: () => void;
  /** Abre una sesión de agente nueva: estando ya en Código, ir a la vista no hacía nada. */
  onNewSession?: () => void;
  editorTheme?: "light" | "dark";
  onToggleTheme?: () => void;
  /** Ver → letra: lo mismo que Ctrl + / − / 0. */
  onFontScale?: (step: 1 | -1 | 0) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLButtonElement | null>(null);
  // Lo que estaba enfocado antes de abrir el ☰, para que Edición actúe sobre eso.
  const focusedBefore = useRef<Element | null>(null);
  const history = useViewHistory(activeView, onSelectView);

  const items = appMenuItems({
    activeView,
    onNewChat,
    onNewSession: () => {
      onNewSession?.();
      onSelectView("editor");
    },
    onOpenSettings: () => onSelectView("settings"),
    onQuit: () => void tauriWindow().then((win) => win.close()).catch(() => notify("No se pudo cerrar la ventana.", "error")),
    onEdit: (command) => void runEdit(command, focusedBefore.current),
    sidebarCollapsed,
    onToggleSidebar,
    editorTheme,
    onToggleTheme,
    onFontScale,
    onToggleFullscreen: () =>
      void tauriWindow()
        .then(async (win) => win.setFullscreen(!(await win.isFullscreen())))
        .catch(() => notify("No se pudo pasar a pantalla completa.", "error")),
    canBack: history.canBack,
    canForward: history.canForward,
    onBack: history.back,
    onForward: history.forward,
    onSelectView,
    onAskDaimon: () => setHelpOpen(true),
    onAbout: () =>
      void import("@tauri-apps/api/app")
        .then(({ getVersion }) => getVersion())
        .then((version) => notify(`Daimon ${version}`, "info"))
        .catch(() => notify("Daimon", "info")),
  });

  // Los atajos que el menú muestra y que el navegador no trae solos (Ctrl+Z, Ctrl+C… y Ctrl + / −
  // / 0 ya andan). Sólo con esta barra, o sea en la app de escritorio.
  const shortcuts = useRef(items);
  shortcuts.current = items;
  useEffect(() => {
    const find = (id: string) =>
      shortcuts.current.flatMap((item) => item.submenu ?? []).find((item) => item.id === id && !item.disabled);
    const onKeyDown = (event: KeyboardEvent) => {
      const ctrl = event.ctrlKey || event.metaKey;
      const id =
        ctrl && !event.altKey && event.key === "," ? "settings"
        : ctrl && !event.altKey && event.key.toLowerCase() === "q" ? "quit"
        : !ctrl && !event.altKey && event.key === "F11" ? "fullscreen"
        : event.altKey && !ctrl && event.key === "ArrowLeft" ? "back"
        : event.altKey && !ctrl && event.key === "ArrowRight" ? "forward"
        : null;
      const item = id ? find(id) : undefined;
      if (!item) return;
      event.preventDefault();
      item.onSelect();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <>
      <button
        ref={menuRef}
        type="button"
        onPointerDown={() => {
          focusedBefore.current = document.activeElement;
        }}
        onClick={() => setMenuOpen((open) => !open)}
        aria-label="Menú"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        title="Menú"
        className={ICON_BUTTON}
      >
        <IconMenu2 size={16} stroke={1.75} />
      </button>
      <Popover open={menuOpen} onOpenChange={setMenuOpen} anchorRef={menuRef} placement="bottom-start">
        <Menu aria-label="Menú de Daimon" className="w-44" items={items} onClose={() => setMenuOpen(false)} />
      </Popover>
      <button
        type="button"
        onClick={onToggleSidebar}
        aria-label={sidebarCollapsed ? "Mostrar el costado" : "Ocultar el costado"}
        title={sidebarCollapsed ? "Mostrar el costado" : "Ocultar el costado"}
        aria-pressed={!sidebarCollapsed}
        className={ICON_BUTTON}
      >
        <IconLayoutSidebar size={16} stroke={1.75} />
      </button>
      <button type="button" onClick={history.back} disabled={!history.canBack} aria-label="Atrás" title="Atrás" className={ICON_BUTTON}>
        <IconChevronLeft size={16} stroke={1.75} />
      </button>
      <button
        type="button"
        onClick={history.forward}
        disabled={!history.canForward}
        aria-label="Adelante"
        title="Adelante"
        className={ICON_BUTTON}
      >
        <IconChevronRight size={16} stroke={1.75} />
      </button>
    </>
  );
}
