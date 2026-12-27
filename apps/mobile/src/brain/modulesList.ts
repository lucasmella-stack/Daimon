import { isModuleEnabled, moduleLabel, type KernelModule } from "@daimon/core";

/** Los módulos de un grupo por el nombre que se lee: se encuentran a ojo, sin buscar. */
export function byLabel(modules: KernelModule[]): KernelModule[] {
  return [...modules].sort((a, b) => moduleLabel(a).localeCompare(moduleLabel(b), "es", { sensitivity: "base" }));
}

/** Al lado del título del grupo: cuántos hay, y si alguno está apagado, cuántos quedan encendidos. */
export function powerCount(modules: KernelModule[]): string {
  const on = modules.filter(isModuleEnabled).length;
  return on === modules.length ? String(modules.length) : `${on} de ${modules.length}`;
}

export function toggleTheme(folded: string[], theme: string): string[] {
  return folded.includes(theme) ? folded.filter((item) => item !== theme) : [...folded, theme];
}
