import { useSyncExternalStore } from "react";

import { logger } from "../app/logger";
import { focusText, screenText } from "../app/observer/screen";
import { suggestIdea, type ObserverTrigger } from "../app/observerApi";

/**
 * Qué está pasando con el Observador:
 * - `idle`: nada que mostrar.
 * - `thinking`: se le pidió una idea a mano y todavía no llegó.
 * - `ready`: hay una idea. Si la pidió la persona se muestra; si salió sola, espera con un globito.
 * - `empty`: se le pidió y no encontró nada útil (sólo se dice cuando fue a mano).
 * - `error`: el modelo no contestó.
 */
export type ObserverPhase = "idle" | "thinking" | "ready" | "empty" | "error";

export interface ObserverState {
  phase: ObserverPhase;
  idea: string | null;
  /** La idea está a la vista (el globo abierto); si no, sólo el globito de aviso. */
  open: boolean;
}

const IDLE: ObserverState = { phase: "idle", idea: null, open: false };

// Fuera de React, como `useHelpOpen`: lo dispara el Cerebro, un atajo o un
// disparador automático, y lo dibuja App. Son árboles distintos.
let state: ObserverState = IDLE;
/** Cada pedido tiene su número: una respuesta vieja no pisa a una nueva ni revive lo que se cerró. */
let asked = 0;
const listeners = new Set<() => void>();

function set(next: ObserverState): void {
  state = next;
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Si el Observador está prendido (mira por su cuenta). Lo dice el host; acá se
 * guarda para que los disparadores no le pidan nada a un Observador apagado.
 */
let enabled = false;

export function setObserverEnabled(value: boolean): void {
  enabled = value;
}

export function observerEnabled(): boolean {
  return enabled;
}

export function useObserver(): ObserverState {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

export function observerState(): ObserverState {
  return state;
}

/** Abre el globo de la idea que estaba esperando. */
export function openIdea(): void {
  if (state.phase === "ready") set({ ...state, open: true });
}

/** Cierra o descarta lo que haya, y deja sin efecto un pedido en vuelo. */
export function dismissObserver(): void {
  asked += 1;
  set(IDLE);
}

/**
 * Le pide una idea al Observador sobre lo que hay en pantalla.
 *
 * A mano muestra que está pensando y abre la respuesta (o dice que no se le
 * ocurre nada). Por un disparador automático trabaja en silencio: sólo aparece,
 * con un globito, si tiene algo que decir.
 *
 * @returns Si hubo una idea.
 */
export async function observe(trigger: ObserverTrigger, section: string, name: string): Promise<boolean> {
  const manual = trigger === "manual";
  // Un disparador automático no interrumpe: ni a un pedido en curso ni a una idea a la vista.
  if (!manual && state.phase !== "idle") return false;
  // Pedir de nuevo mientras piensa no reinicia: tirar el pedido en vuelo y empezar otro
  // (el local tarda ~9 s) hacía que, insistiendo, la idea no llegara nunca.
  if (manual && state.phase === "thinking") return false;
  const id = ++asked;
  if (manual) set({ phase: "thinking", idea: null, open: true });
  try {
    const idea = await suggestIdea({
      section,
      screen: screenText(),
      focus: focusText(),
      name,
      trigger,
    });
    if (id !== asked) return false;
    if (idea.suggestion) {
      set({ phase: "ready", idea: idea.suggestion, open: manual });
      return true;
    }
    set(manual ? { phase: "empty", idea: null, open: true } : IDLE);
    return false;
  } catch (cause) {
    logger.warn("El Observador no pudo pensar:", cause);
    if (id !== asked) return false;
    set(manual ? { phase: "error", idea: null, open: true } : IDLE);
    return false;
  }
}
