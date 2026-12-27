import { IconBrain, IconDeviceDesktopCode, IconSmartHome } from "@tabler/icons-react";
import { isSurfaceEnabled } from "../../app/productProfile.js";
import type { ShellView } from "../ShellSidebar.js";
import { ChatIcon } from "../icons/ChatIcon.js";
import { DControlIcon } from "../icons/DControlIcon.js";
import { RadarIcon } from "../icons/RadarIcon.js";
import type { SegmentedOption } from "../ui/Segmented.js";

/** Vistas del espacio de código: comparten el menú del editor. */
export const CODE_VIEWS: ShellView[] = ["editor", "automations"];
/** Vistas que comparten el menú del Cerebro: Módulos vive adentro. */
export const BRAIN_VIEWS: ShellView[] = ["kernel", "customize"];
export const CHAT_VIEWS: ShellView[] = ["chat", "bots", "projects", "memory"];

/** La sección (pestaña) a la que pertenece una vista; `null` si no es de ninguna (Ajustes). */
export function activeSectionOf(view: ShellView): ShellView | null {
  if (CHAT_VIEWS.includes(view)) return "chat";
  if (CODE_VIEWS.includes(view)) return "editor";
  if (BRAIN_VIEWS.includes(view)) return "kernel";
  if (view === "radar" || view === "house" || view === "servers") return view;
  return null;
}

/**
 * Las secciones habilitadas, como pestañas de ícono. Una sola lista para el costado y la barra.
 * Servidores sólo va con D-Control conectado (`useDControlConnected`): es un complemento.
 */
export function sectionOptions(size = 19, dControlConnected = false): SegmentedOption<ShellView>[] {
  return [
    { value: "chat", label: "", icon: <ChatIcon size={size} stroke={1.75} />, "aria-label": "Chat" },
    { value: "editor", label: "", icon: <IconDeviceDesktopCode size={size} stroke={1.75} />, "aria-label": "Editor" },
    ...(isSurfaceEnabled("radar")
      ? [{ value: "radar" as const, label: "", icon: <RadarIcon size={size} stroke={1.75} />, "aria-label": "Radar" }]
      : []),
    ...(isSurfaceEnabled("house")
      ? [{ value: "house" as const, label: "", icon: <IconSmartHome size={size} stroke={1.75} />, "aria-label": "Casa" }]
      : []),
    ...(dControlConnected && isSurfaceEnabled("servers")
      ? [{ value: "servers" as const, label: "", icon: <DControlIcon size={size} />, "aria-label": "Servidores" }]
      : []),
    ...(isSurfaceEnabled("kernel")
      ? [{ value: "kernel" as const, label: "", icon: <IconBrain size={size} stroke={1.75} />, "aria-label": "Cerebro" }]
      : []),
  ];
}
