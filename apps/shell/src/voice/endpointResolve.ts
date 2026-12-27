/**
 * Pure resolution of a service base URL — no module-level state, so it's
 * directly testable. `endpoints.ts` feeds it the live env/backend-host/window
 * values once at module load.
 *
 * Precedence: build-time env override → runtime backend-host override (phone
 * over Tailscale) → PWA/dev origin (only when `allowOrigin`) → localhost
 * fallback.
 */
export interface ResolveInput {
  /** Build-time override (VITE_*), wins outright when set. */
  env?: string;
  /** Runtime backend host (scheme + host, no port), e.g. http://pc.ts.net. */
  backendHost: string;
  /** This service's port on the PC. */
  port: number;
  /** Appended to the backend-host override (e.g. "/v1" for the LLM). */
  pathSuffix?: string;
  /** The window origin when served from a known PWA/dev host, else null. */
  pwaOrigin: string | null;
  /** Localhost default when nothing else matches. */
  fallback: string;
  /** Whether the PWA-origin shortcut applies (false for the LLM). */
  allowOrigin: boolean;
}

export function resolveServiceUrl(input: ResolveInput): string {
  if (input.env) return input.env;
  if (input.backendHost) return `${input.backendHost}:${input.port}${input.pathSuffix ?? ''}`;
  if (input.allowOrigin && input.pwaOrigin) return input.pwaOrigin;
  return input.fallback;
}

const LOCAL_DAIMON_HOSTS = new Set(['daimon.localhost', 'daimon.local']);

/** The window origin iff served from a known Daimon PWA/dev host, else null. */
export function pwaOriginOrNull(location: Pick<Location, 'hostname' | 'port' | 'origin'> | undefined): string | null {
  if (!location) return null;
  if (LOCAL_DAIMON_HOSTS.has(location.hostname)) return location.origin;
  // 5173: vite dev (interactive). 5273: the launcher's preview, moved off the
  // Vite default so it stops squatting other projects' ports (issue #265).
  if (location.port === '5173' || location.port === '5273') return location.origin;
  return null;
}
