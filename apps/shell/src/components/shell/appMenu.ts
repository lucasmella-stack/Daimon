import type { MenuItem } from "../ui/Menu.js";
import type { ShellView } from "../ShellSidebar.js";
import { activeSectionOf, sectionOptions } from "./sections.js";

/**
 * El ☰ de la barra de la ventana, como el menú de la app de Claude (el de antes repetía
 * lo que ya está a la vista). Archivo, Edición, Ver, Ir y Ayuda, cada uno con su submenú; los atajos
 * se muestran a la derecha y son los mismos que andan con el teclado.
 */
export interface AppMenuActions {
  activeView: ShellView;
  onNewChat: () => void;
  onNewSession: () => void;
  onOpenSettings: () => void;
  onQuit: () => void;
  /** Deshacer, rehacer, cortar, copiar, pegar o seleccionar todo, sobre lo que estaba enfocado. */
  onEdit: (command: EditCommand) => void;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  editorTheme?: "light" | "dark";
  onToggleTheme?: () => void;
  /** Agrandar (1), achicar (-1) o volver al tamaño normal (0) de la letra: lo de Ctrl + / − / 0. */
  onFontScale: (step: 1 | -1 | 0) => void;
  onToggleFullscreen: () => void;
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
  onSelectView: (view: ShellView) => void;
  onAskDaimon: () => void;
  onAbout: () => void;
}

export type EditCommand = "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll";

const EDIT: { command: EditCommand; label: string; shortcut: string; divider?: boolean }[] = [
  { command: "undo", label: "Deshacer", shortcut: "Ctrl+Z" },
  { command: "redo", label: "Rehacer", shortcut: "Ctrl+Mayús+Z" },
  { command: "cut", label: "Cortar", shortcut: "Ctrl+X", divider: true },
  { command: "copy", label: "Copiar", shortcut: "Ctrl+C" },
  { command: "paste", label: "Pegar", shortcut: "Ctrl+V" },
  { command: "selectAll", label: "Seleccionar todo", shortcut: "Ctrl+A", divider: true },
];

export function appMenuItems(a: AppMenuActions): MenuItem[] {
  const section = activeSectionOf(a.activeView);
  const archivo: MenuItem[] = [
    { id: "new-chat", label: "Nuevo chat", onSelect: a.onNewChat },
    { id: "new-session", label: "Nueva sesión de Código", onSelect: a.onNewSession },
    { id: "settings", label: "Ajustes", shortcut: "Ctrl+,", divider: true, onSelect: a.onOpenSettings },
    { id: "quit", label: "Salir", shortcut: "Ctrl+Q", divider: true, onSelect: a.onQuit },
  ];
  const edicion: MenuItem[] = EDIT.map((item) => ({
    id: `edit-${item.command}`,
    label: item.label,
    shortcut: item.shortcut,
    divider: item.divider,
    onSelect: () => a.onEdit(item.command),
  }));
  const ver: MenuItem[] = [
    {
      id: "sidebar",
      label: a.sidebarCollapsed ? "Mostrar el costado" : "Ocultar el costado",
      onSelect: a.onToggleSidebar,
    },
    ...(a.onToggleTheme
      ? [{ id: "theme", label: a.editorTheme === "light" ? "Modo oscuro" : "Modo claro", onSelect: a.onToggleTheme }]
      : []),
    { id: "zoom-in", label: "Agrandar la letra", shortcut: "Ctrl++", divider: true, onSelect: () => a.onFontScale(1) },
    { id: "zoom-out", label: "Achicar la letra", shortcut: "Ctrl+−", onSelect: () => a.onFontScale(-1) },
    { id: "zoom-reset", label: "Tamaño normal", shortcut: "Ctrl+0", onSelect: () => a.onFontScale(0) },
    { id: "fullscreen", label: "Pantalla completa", shortcut: "F11", divider: true, onSelect: a.onToggleFullscreen },
  ];
  const ir: MenuItem[] = [
    { id: "back", label: "Atrás", shortcut: "Alt+←", disabled: !a.canBack, onSelect: a.onBack },
    { id: "forward", label: "Adelante", shortcut: "Alt+→", disabled: !a.canForward, onSelect: a.onForward },
    ...sectionOptions(15).map((option, n) => ({
      id: `go-${option.value}`,
      label: option["aria-label"] ?? String(option.value),
      checked: section === option.value,
      divider: n === 0,
      onSelect: () => a.onSelectView(option.value),
    })),
    { id: "go-settings", label: "Ajustes", divider: true, onSelect: a.onOpenSettings },
  ];
  const ayuda: MenuItem[] = [
    { id: "ask", label: "Preguntarle a Daimon", onSelect: a.onAskDaimon },
    { id: "about", label: "Acerca de Daimon", divider: true, onSelect: a.onAbout },
  ];
  const top = (id: string, label: string, submenu: MenuItem[]): MenuItem => ({ id, label, submenu, onSelect: () => {} });
  return [
    top("archivo", "Archivo", archivo),
    top("edicion", "Edición", edicion),
    top("ver", "Ver", ver),
    top("ir", "Ir", ir),
    top("ayuda", "Ayuda", ayuda),
  ];
}
