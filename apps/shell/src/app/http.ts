import { authHeaders } from './auth';
import { daimonKeyHeaders } from './remote';

/** `RequestInit` plus a message used when the error body carries no `detail`. */
export interface FetchJsonInit extends RequestInit {
  /** Error message when the response body has no FastAPI-style `detail`. */
  fallbackError?: string;
}

/**
 * Cabeceras obligatorias en TODA request al host.
 *
 * host-rs (`services/host-rs/src/auth.rs`) exige `X-Daimon-Key` en cualquier
 * ruta que no sea `/health` ni `/api/auth/*`: apenas `DAIMON_API_KEY` está
 * seteada — que es exactamente el caso del móvil por Tailscale — una llamada
 * sin la key devuelve 401. Por eso todo `fetch` crudo al host debe pasar por
 * acá, no solo `fetchJson`.
 *
 * @param extra Cabeceras propias de la llamada (p. ej. `Content-Type`).
 */
export function hostHeaders(extra?: Record<string, string>): Record<string, string> {
  return { ...extra, ...authHeaders(), ...daimonKeyHeaders() };
}

/** `hostHeaders` para el caso más común: un body JSON. */
export function jsonHostHeaders(extra?: Record<string, string>): Record<string, string> {
  return hostHeaders({ 'Content-Type': 'application/json', ...extra });
}

/** FastAPI errors ship as `{"detail": "..."}` — surface that to the caller. */
async function errorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { detail?: unknown };
    if (typeof body.detail === 'string' && body.detail.length > 0) return body.detail;
  } catch {
    // Non-JSON error body — keep the fallback.
  }
  return fallback;
}

/**
 * Fetch + JSON parse with the auth session merged in.
 *
 * Single place for host request error handling: on non-2xx it throws an
 * Error carrying the server `detail` when present, otherwise `fallbackError`
 * or a generic HTTP-status message.
 */
export async function fetchJson<T>(url: string, init: FetchJsonInit = {}): Promise<T> {
  const { fallbackError, ...requestInit } = init;
  const headers = new Headers(requestInit.headers);
  for (const [key, value] of Object.entries(hostHeaders())) {
    headers.set(key, value);
  }
  const res = await fetch(url, { ...requestInit, headers });
  if (!res.ok) {
    throw new Error(await errorMessage(res, fallbackError ?? `Request failed: HTTP ${res.status}`));
  }
  return (await res.json()) as T;
}
