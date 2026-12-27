import { useSyncExternalStore } from "react";

import { DEFAULT_EYES, EYE_STYLES } from "../bots/monitors";

/**
 * Los ojos que eligió la persona en los Ajustes compartidos. Los escribe `useThemeSync` cada vez
 * que lee los Ajustes (al abrir y al volver a la app), así no hay un pedido más al host.
 */
let current: string = DEFAULT_EYES;
const listeners = new Set<() => void>();

export function setEyeStyle(style: string | null | undefined): void {
  const next = EYE_STYLES.some((eyes) => eyes.id === style) ? (style as string) : DEFAULT_EYES;
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

export function getEyeStyle(): string {
  return current;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useEyeStyle(): string {
  return useSyncExternalStore(subscribe, getEyeStyle);
}

/** El color de unos ojos (el «glow» del escritorio); los de Daimon si no se conoce el estilo. */
export function eyeGlow(style: string | null | undefined): string {
  return (EYE_STYLES.find((eyes) => eyes.id === style) ?? EYE_STYLES[0])!.color;
}

/**
 * El color de los ojos listo para una tecla llena (`--color-eye-accent` del escritorio): el pastel
 * tal cual en los temas oscuros; en los claros, 45 % hacia el negro para que se lea sobre blanco.
 */
export function eyeAccent(style: string | null | undefined, light: boolean): string {
  const glow = eyeGlow(style);
  if (!light) return glow;
  const channels = [1, 3, 5].map((at) => Math.round(parseInt(glow.slice(at, at + 2), 16) * 0.55));
  return `#${channels.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

/** Lo que va encima de la tecla: oscuro sobre el pastel, blanco sobre el tono oscurecido. */
export function eyeAccentInk(light: boolean): string {
  return light ? "#ffffff" : "#141414";
}
