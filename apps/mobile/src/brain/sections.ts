import { IconAtom2, IconBrain, IconCpu, IconCube, IconPlug, type Icon } from "@tabler/icons-react-native";

/**
 * Las secciones del Cerebro, en el orden del menú del escritorio (`BrainNav`, desde el 28/11):
 * Stack se fusionó en Modelos con Agentes, Complementos pasó a llamarse Conexiones y Personalizar,
 * Módulos.
 */
export type BrainSection = "kernel" | "mismem" | "modelos" | "conexiones" | "modulos";

export const BRAIN_SECTIONS: { id: BrainSection; label: string; Icon: Icon }[] = [
  { id: "kernel", label: "Kernel", Icon: IconCpu },
  { id: "mismem", label: "misMEM", Icon: IconBrain },
  { id: "modelos", label: "Modelos", Icon: IconCube },
  { id: "conexiones", label: "Conexiones", Icon: IconPlug },
  { id: "modulos", label: "Módulos", Icon: IconAtom2 },
];

/** Los nombres de antes del 29/11: un enlace o una ruta guardada con ellos abre su sección nueva. */
const RENAMED: Record<string, BrainSection> = {
  agentes: "modelos",
  stack: "modelos",
  complementos: "conexiones",
  personalizar: "modulos",
};

export function isBrainSection(value: unknown): value is BrainSection {
  return BRAIN_SECTIONS.some((section) => section.id === value);
}

/** La sección de una ruta (`/cerebro/<seccion>`), con los nombres viejos llevados a los nuevos. */
export function brainSectionOf(value: unknown): BrainSection {
  if (isBrainSection(value)) return value;
  return (typeof value === "string" && Object.hasOwn(RENAMED, value) && RENAMED[value]) || "kernel";
}
