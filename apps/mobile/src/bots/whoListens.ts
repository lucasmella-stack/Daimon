import AsyncStorage from "@react-native-async-storage/async-storage";
import type { PhoneSttFallback, PhoneSttState } from "@daimon/core";

import { hostRequest } from "./client";
import { listenerFor, type DictationListener } from "./dictationPlan";

const FALLBACK_KEY = "daimon.dictado.respaldo";
/** Lo que se espera a la PC antes de darla por ausente: el micrófono no puede tardar en prender. */
const PROBE_TIMEOUT_MS = 2500;

/** El respaldo que se supo la última vez: sin la PC no hay a quién preguntarle. */
export async function readFallback(): Promise<PhoneSttFallback> {
  return (await AsyncStorage.getItem(FALLBACK_KEY)) === "android"
    ? "android"
    : "none";
}

export async function saveFallback(value: PhoneSttFallback): Promise<void> {
  await AsyncStorage.setItem(FALLBACK_KEY, value);
}

interface Deps {
  request: (path: string) => Promise<Response>;
  readFallback: () => Promise<PhoneSttFallback>;
  saveFallback: (value: PhoneSttFallback) => Promise<void>;
  timeoutMs: number;
}

const DEFAULTS: Deps = {
  request: (path) => hostRequest(path),
  readFallback,
  saveFallback,
  timeoutMs: PROBE_TIMEOUT_MS,
};

/** Al tocar el micrófono: le pregunta a la PC con qué oye el teléfono; si no está, manda el respaldo guardado. */
export async function whoListens(
  deps: Deps = DEFAULTS,
): Promise<DictationListener> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), deps.timeoutMs);
  });
  const res = await Promise.race([deps.request("/v1/senses/stt/phone").catch(() => null), timeout]).finally(() => clearTimeout(timer));
  // El relevo contesta 502–504 cuando la PC no está, no contesta o se cortó (`relay/transport.ts`);
  // un 500 es un host caído a mitad de camino: tampoco va a poder dictar.
  if (!res || res.status >= 500) return listenerFor(null, await deps.readFallback());
  // La PC está pero no sabe del oído del teléfono (un host viejo): dicta ella, al terminar.
  if (!res.ok) return "pc";
  const state = (await res.json().catch(() => null)) as Partial<PhoneSttState> | null;
  if (!state?.route) return "pc";
  const fallback = state.fallback === "android" || state.fallback === "none" ? state.fallback : null;
  if (fallback) await deps.saveFallback(fallback);
  return listenerFor(state as PhoneSttState, fallback ?? "none");
}
