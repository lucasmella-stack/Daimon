import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';
import { daimonKeyHeaders, getBackendHost } from './remote';
import { isTauriRuntime } from './tauriRuntime';

/** Lo más que se espera al motor. Pasado esto las consultas salen igual y cada pantalla dice su error. */
export const HOST_START_LIMIT_MS = 60_000;
const ASK_AGAIN_MS = 250;
/** El puerto cerrado, o la puerta sin nadie atrás, lo dicen en el acto. Si tarda más, hay alguien, aunque lento. */
const REFUSAL_MS = 1_500;
/** Lo que contesta la puerta (host-rs, que arranca antes) mientras el motor no está. */
const NOBODY_BEHIND = new Set([502, 503, 504]);

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function hostIsMissing(direct: typeof fetch, baseUrl: string): Promise<boolean> {
  // Una ruta del motor y no `/health`, que la contesta la puerta sola.
  const refused = direct(`${baseUrl}/v1/settings`, { cache: 'no-store', headers: daimonKeyHeaders() }).then(
    (answer) => NOBODY_BEHIND.has(answer.status),
    () => true,
  );
  return Promise.race([refused, wait(REFUSAL_MS).then(() => false)]);
}

async function untilHostAnswers(direct: typeof fetch, baseUrl: string): Promise<void> {
  const limit = Date.now() + HOST_START_LIMIT_MS;
  while ((await hostIsMissing(direct, baseUrl)) && Date.now() < limit) await wait(ASK_AGAIN_MS);
}

/**
 * La app instalada abre la ventana a la vez que el motor, que tarda unos segundos. Lo que se le pide
 * mientras tanto espera a que atienda, en vez de fallar: casi todo se pide una sola vez al abrir, y
 * quedaba sin leer hasta reabrir la ventana (28/12/2026).
 *
 * Va sobre `fetch` y no en cada pantalla porque son unas cuarenta puertas distintas al motor, y la
 * que se agregue mañana tiene que esperar igual.
 */
export function holdRequestsWhileHostStarts(baseUrl = LOCAL_HOST_BASE_URL): void {
  if (!isTauriRuntime() || getBackendHost()) return;
  const direct = window.fetch.bind(window);
  let starting = true;
  const started = untilHostAnswers(direct, baseUrl).finally(() => {
    starting = false;
  });
  window.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (starting && url.startsWith(`${baseUrl}/`)) await Promise.race([started, cancelled(init?.signal)]);
    // Cancelada mientras esperaba: `fetch` la rechaza sin mandarla.
    return direct(input, init);
  };
}

function cancelled(signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) resolve();
    signal?.addEventListener('abort', () => resolve(), { once: true });
  });
}
