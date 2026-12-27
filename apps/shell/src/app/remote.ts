import { loadFromStorage, saveToStorage } from './storage';
import { isTauriRuntime } from './tauriRuntime';

const API_KEY_STORAGE_KEY = 'daimon_api_key';
const BACKEND_HOST_STORAGE_KEY = 'daimon_backend_host';

function normalizeBackendHost(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

/**
 * The shared-secret key host-rs/host-python check on every request (see
 * `services/host-rs/src/auth.rs` / `services/host/daimon_host/auth_middleware.py`).
 * Empty when unset — both backends then run unauthenticated too, matching
 * local-only use; this is unrelated to `auth.ts`'s cosmetic login session.
 */
export function getDaimonApiKey(): string {
  return loadFromStorage<string>(API_KEY_STORAGE_KEY, '');
}

export function setDaimonApiKey(key: string): void {
  saveToStorage(API_KEY_STORAGE_KEY, key.trim());
}

/**
 * Seed the key for a browser running on the same machine as Daimon.
 * The Python endpoint verifies the TCP peer is loopback and is disabled unless
 * setup-workbench explicitly enabled it. Remote clients still paste the key in
 * Settings; no secret is baked into the frontend bundle.
 */
export async function bootstrapLocalDaimonApiKey(): Promise<boolean> {
  if (getDaimonApiKey()) return true;
  if (typeof window === 'undefined') return false;
  const localHosts = new Set(['localhost', '127.0.0.1', '::1', 'daimon.localhost', 'daimon.local']);
  if (!localHosts.has(window.location.hostname)) return false;
  const ownPort = window.__DAIMON_PORTS__?.python;
  const pythonUrl = (ownPort ? `http://127.0.0.1:${ownPort}` : import.meta.env.VITE_DAIMON_PYTHON_URL ?? 'http://127.0.0.1:8082')
    .replace(/\/+$/, '');
  // Recién instalado, la ventana abre antes que el host: sin esperarlo quedaba sin clave hasta reabrirla.
  const deadline = Date.now() + (isTauriRuntime() ? HOST_START_WAIT_MS : 0);
  for (;;) {
    const answer = await requestLocalKey(pythonUrl);
    if (answer !== 'unreachable' || Date.now() >= deadline) return answer === 'ok';
    await new Promise((resolve) => setTimeout(resolve, HOST_RETRY_MS));
  }
}

/** Lo que se espera a que el host termine de arrancar, sólo en la app de escritorio. */
const HOST_START_WAIT_MS = 30_000;
const HOST_RETRY_MS = 300;
/** Un puerto que acepta y no contesta no puede dejar la ventana sin dibujar. */
const HOST_ANSWER_MS = 3_000;

async function requestLocalKey(pythonUrl: string): Promise<'ok' | 'refused' | 'unreachable'> {
  try {
    const response = await fetch(`${pythonUrl}/v1/local/bootstrap`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(HOST_ANSWER_MS),
    });
    if (!response.ok) return 'refused';
    const payload = (await response.json()) as { api_key?: unknown };
    if (typeof payload.api_key !== 'string' || !payload.api_key.trim()) return 'refused';
    setDaimonApiKey(payload.api_key);
    return 'ok';
  } catch {
    return 'unreachable';
  }
}

/** Header to attach to every request to host-rs/host-python. */
export function daimonKeyHeaders(): Record<string, string> {
  const key = getDaimonApiKey();
  return key ? { 'X-Daimon-Key': key } : {};
}

/**
 * Optional backend host override — scheme + host with NO port and no trailing
 * slash, e.g. `http://mypc.tailnet.ts.net` or `http://100.x.x.x`. When set (the
 * phone-over-Tailscale case), the four service base URLs derive from it plus
 * each service's port (see `voice/endpoints.ts`). Empty -> localhost defaults,
 * so Tailscale is opt-in, never forced.
 */
export function getBackendHost(): string {
  return normalizeBackendHost(loadFromStorage<string>(BACKEND_HOST_STORAGE_KEY, ''));
}

export function setBackendHost(host: string): void {
  saveToStorage(BACKEND_HOST_STORAGE_KEY, normalizeBackendHost(host));
}

