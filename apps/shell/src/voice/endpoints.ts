import { getBackendHost } from '../app/remote';
import { pwaOriginOrNull, resolveServiceUrl } from './endpointResolve';

/**
 * Backend service ports on the PC. Over a Tailscale tailnet all four are
 * reachable at the same host, so a single configured "backend host" plus these
 * ports resolves every service. See `endpointResolve.ts` for the (tested) pure
 * resolution logic; this module just feeds it the live values once at load.
 */
// Los puertos donde `scripts/daimon` levanta cada servicio. `host` es host-rs,
// la puerta única del shell: atiende lo suyo y proxea el resto al host de
// Python. Decía 8080 —el default histórico del binario de Rust— así que una
// instalación nueva, sin .env.local, hablaba con un puerto vacío.
export const PORTS = { tts: 7869, whisper: 8001, llm: 8000, host: 8180, vision: 7871, mismemViewer: 8183, dControl: 8184 } as const

/** La dirección que dijo la ventana instalada (main.rs). La del clon no dice nada: vale lo compilado. */
function own(service: keyof DaimonPorts, path = ''): string | undefined {
  const port = typeof window === 'undefined' ? undefined : window.__DAIMON_PORTS__?.[service];
  return port ? `http://127.0.0.1:${port}${path}` : undefined;
}

// La puerta del host a la interfaz real de misMEM (daimon_host/mismem_viewer_gate.py):
// sólo escucha en loopback, así que no pasa por el host remoto ni por el origen de la PWA.
export const MISMEM_VIEWER_URL = `${own('mismemViewer') ?? `http://127.0.0.1:${PORTS.mismemViewer}`}/viewer/`;

// La puerta del host a la web real de D-Control (daimon_host/d_control_gate.py): también sólo loopback.
export const D_CONTROL_URL = `${own('dControl') ?? `http://127.0.0.1:${PORTS.dControl}`}/`;

const backendHost = getBackendHost();
/** Con otra PC elegida en Cerebro mandan sus puertos, no los de la ventana instalada. */
const ownUnlessRemote: typeof own = (service, path) => (backendHost ? undefined : own(service, path));
const pwaOrigin = pwaOriginOrNull(typeof window !== 'undefined' ? window.location : undefined);

export const LOCAL_TTS_BASE_URL = resolveServiceUrl({
  env: ownUnlessRemote('tts') ?? import.meta.env.VITE_LOCAL_TTS_URL,
  backendHost, port: PORTS.tts, pwaOrigin, allowOrigin: true, fallback: 'http://localhost:7869',
});

export const LOCAL_WHISPER_BASE_URL = resolveServiceUrl({
  env: ownUnlessRemote('whisper') ?? import.meta.env.VITE_WHISPER_URL,
  backendHost, port: PORTS.whisper, pwaOrigin, allowOrigin: true, fallback: 'http://localhost:8001',
});

// The LLM (llama-server) is never reached through the PWA origin — always a
// direct host:port — so allowOrigin is false.
export const LOCAL_LLM_BASE_URL = resolveServiceUrl({
  env: ownUnlessRemote('llm', '/v1') ?? import.meta.env.VITE_LLM_BASE_URL,
  backendHost, port: PORTS.llm, pathSuffix: '/v1', pwaOrigin, allowOrigin: false, fallback: 'http://localhost:8000/v1',
});

// Daimon host backend (hardware probe, model recommender, escalation policy).
export const LOCAL_HOST_BASE_URL = resolveServiceUrl({
  env: ownUnlessRemote('host') ?? import.meta.env.VITE_HOST_URL,
  backendHost, port: PORTS.host, pwaOrigin, allowOrigin: true, fallback: `http://localhost:${PORTS.host}`,
});

// Visión del D-Hårband (:7871). El proxy de la PWA no publica esta ruta, así que
// siempre va directo a host:puerto (allowOrigin: false).
export const LOCAL_VISION_URL = resolveServiceUrl({
  env: import.meta.env.VITE_HARBAND_VISION_URL,
  backendHost, port: PORTS.vision, pathSuffix: '/v1/vision', pwaOrigin, allowOrigin: false,
  fallback: 'http://localhost:7871/v1/vision',
});

// Con un motor de nube elegido en Modelos, el host contesta como los servidores
// locales: `${CLOUD_STT_URL}/inference` (whisper-server) y
// `${CLOUD_TTS_URL}/v1/tts/stream` (servidor de voz), y por detrás llama al proveedor.
export const CLOUD_STT_URL = `${LOCAL_HOST_BASE_URL}/v1/senses/stt`;
export const CLOUD_TTS_URL = `${LOCAL_HOST_BASE_URL}/v1/senses/tts`;
