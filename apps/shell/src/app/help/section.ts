import type { BrainTab } from "../../hooks/useBrainTab";
import type { ShellView } from "../../components/ShellSidebar";

const BRAIN_TABS: Record<BrainTab, string> = {
  kernel: "Kernel",
  models: "Modelos",
  memory: "misMEM",
  connectors: "Conexiones",
};

const VIEWS: Partial<Record<ShellView, string>> = {
  chat: "Chat",
  projects: "Chat → Proyectos",
  memory: "Chat → Memoria",
  editor: "Editor",
  automations: "Editor → Automatizaciones",
  customize: "Cerebro → Módulos",
  settings: "Ajustes",
};

/** El nombre de la sección donde está la persona, para que la ayuda sepa de qué se habla. */
export function sectionName(view: ShellView, brainTab: BrainTab): string {
  if (view === "kernel") return `Cerebro → ${BRAIN_TABS[brainTab]}`;
  return VIEWS[view] ?? view;
}
