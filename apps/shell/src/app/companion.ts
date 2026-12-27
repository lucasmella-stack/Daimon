import { useSyncExternalStore } from "react";

import { SETTINGS_STORAGE_KEY } from "./identity";
import { logger } from "./logger";

// Las opciones viven en el core: el teléfono las ofrece igual.
export { type CompanionReply, DEFAULT_COMPANION_REPLY, isCompanionReply, COMPANION_REPLY_OPTIONS, type CompanionActLevel, DEFAULT_COMPANION_ACT_LEVEL, isCompanionActLevel, COMPANION_ACT_LEVEL_OPTIONS } from "@daimon/core";
import { DEFAULT_COMPANION_ACT_LEVEL, DEFAULT_COMPANION_REPLY, isCompanionActLevel, isCompanionReply, type CompanionActLevel, type CompanionReply } from "@daimon/core";

/** Lo que hace el ítem «Daimon acompañante» según dónde corre la app y si ya está afuera. */
export type CompanionToggle = "put-away" | "ask" | "take-out";

/**
 * Guardarlo es directo. Sacarlo pregunta antes cómo contesta y avisa que va a ver la
 * pantalla, pero sólo donde hay pantallita (la app de escritorio): en el navegador y en
 * Android el acompañante es la copia dentro de la app, y nada de lo que el modal promete
 * —mirar sólo lo señalado, voz o escrito, el permiso del sistema— vale ahí.
 */
export function companionToggle(state: { out: boolean; hasScreenWindow: boolean }): CompanionToggle {
  if (state.out) return "put-away";
  return state.hasScreenWindow ? "ask" : "take-out";
}

/**
 * Lo elegido al sacar a Daimon. Lo guarda la app con el resto de los ajustes; la
 * pantallita es otra ventana y lo lee del mismo lugar.
 */
export function readCompanionReply(): CompanionReply {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    const value = raw ? (JSON.parse(raw) as { companionReply?: unknown }).companionReply : undefined;
    return isCompanionReply(value) ? value : DEFAULT_COMPANION_REPLY;
  } catch (err) {
    logger.warn("Ajustes ilegibles: el acompañante contesta por voz.", err);
    return DEFAULT_COMPANION_REPLY;
  }
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

/** El modo elegido, en la ventana de la pantallita: sigue lo que cambie la app. */
export function useCompanionReply(): CompanionReply {
  return useSyncExternalStore(subscribe, readCompanionReply, () => DEFAULT_COMPANION_REPLY);
}

function readCompanionActLevel(): CompanionActLevel {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    const value = raw ? (JSON.parse(raw) as { companionActLevel?: unknown }).companionActLevel : undefined;
    return isCompanionActLevel(value) ? value : DEFAULT_COMPANION_ACT_LEVEL;
  } catch (err) {
    logger.warn("Ajustes ilegibles: el acompañante actúa con el nivel de siempre.", err);
    return DEFAULT_COMPANION_ACT_LEVEL;
  }
}

/** Cuánto actúa solo, en la ventana de la pantallita (Hablationx usa el mismo nivel que la app). */
export function useCompanionActLevel(): CompanionActLevel {
  return useSyncExternalStore(subscribe, readCompanionActLevel, () => DEFAULT_COMPANION_ACT_LEVEL);
}
