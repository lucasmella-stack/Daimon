import { fetchJson } from "./http";
import { LOCAL_HOST_BASE_URL } from "../voice/endpoints";

/** Si el Observador mira por su cuenta y con qué modelo piensa. */
export interface ObserverConfig {
  enabled: boolean;
  /** `local` o el id de una conexión de nube. */
  target: string;
  model: string | null;
  /** `false` = la conexión elegida ya no sirve: piensa el local. */
  available?: boolean;
}

/** Por qué se pide una idea: a mano, o por un disparador que sólo vale con el Observador prendido. */
export type ObserverTrigger = "manual" | "error" | "stuck";

export interface ObserverRequest {
  section: string;
  screen: string;
  focus: string | null;
  name: string;
  trigger: ObserverTrigger;
  /** El último cuadro de la pantallita en vivo (JPEG base64), sólo en modo acompañante. */
  image?: string;
}

export interface ObserverIdea {
  /** `null` = el modelo no encontró nada útil que decir. */
  suggestion: string | null;
  source: "local" | "cloud";
  model: string;
  memories: number;
  /** Si el modelo miró la captura (uno sin visión piensa sólo con el texto). */
  saw_screen?: boolean;
}

const BASE = `${LOCAL_HOST_BASE_URL}/v1/observer`;

export function getObserver(): Promise<ObserverConfig> {
  return fetchJson(BASE, { cache: "no-store" });
}

export function setObserver(enabled: boolean, target: string, model: string | null): Promise<ObserverConfig> {
  return fetchJson(BASE, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(model ? { enabled, target, model } : { enabled, target }),
  });
}

export function suggestIdea(request: ObserverRequest): Promise<ObserverIdea> {
  return fetchJson(`${BASE}/suggest`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
}
