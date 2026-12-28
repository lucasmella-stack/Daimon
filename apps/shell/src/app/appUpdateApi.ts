import { fetchJson } from "./http";
import { LOCAL_HOST_BASE_URL } from "../voice/endpoints";

/** En qué está la actualización de la app instalada (`daimon_host/app_update.py`). */
export interface AppUpdate {
  current: string | null;
  latest: string | null;
  /** Hay una versión publicada más nueva que la instalada. */
  available: boolean;
  state: "quieta" | "bajando" | "instalando" | "reabriendo";
  /** Cuánto se bajó, de 0 a 100. */
  progress: number;
  error: string | null;
  /** Cuando Ubuntu no pudo pedir la contraseña: lo que falta correr a mano. */
  command: string | null;
}

const URL = `${LOCAL_HOST_BASE_URL}/v1/app-update`;

export function readAppUpdate(): Promise<AppUpdate> {
  return fetchJson(URL, { cache: "no-store" });
}

export function startAppUpdate(): Promise<AppUpdate> {
  return fetchJson(URL, { method: "POST" });
}
