import { replyOrder } from "@daimon/core";

import { LOST_MS } from "../daimon/repeat";

export interface Poller {
  /** Pide enseguida y después cada tanto; si ya andaba, sólo pide enseguida. */
  start: () => void;
  /** Deja de pedir y corta lo que esté en camino. */
  stop: () => void;
  /** Pide ahora; termina cuando la respuesta se usó o se descartó. */
  now: () => Promise<void>;
  /** Algo cambió de este lado: lo que ya había salido trae lo de antes y no vale. */
  discardPending: () => void;
}

/**
 * Vuelve a pedir lo mismo cada `everyMs`. Vale la respuesta más nueva que LLEGÓ: cortar el pedido
 * anterior en cada vuelta dejaba la pantalla sin datos si la PC o la señal tardaban más que eso.
 * Tampoco sale otro mientras el anterior no volvió: Android abre cinco conexiones por servidor, y
 * con las cinco esperando un mensaje de la Charla hace cola.
 */
export function createPoller<V>(
  load: (signal: AbortSignal) => Promise<V>,
  everyMs: number,
  { onData, onError }: { onData: (data: V) => void; onError: (message: string) => void },
): Poller {
  const order = replyOrder();
  const inFlight = new Set<AbortController>();
  let timer: ReturnType<typeof setInterval> | null = null;

  const cut = (request: AbortController) => {
    request.abort();
    inFlight.delete(request);
  };

  const now = async () => {
    const request = new AbortController();
    inFlight.add(request);
    const lost = setTimeout(() => cut(request), LOST_MS);
    const turn = order.start();
    const counts = () => !request.signal.aborted && order.accept(turn);
    try {
      const data = await load(request.signal);
      if (counts()) onData(data);
    } catch (cause) {
      if (counts()) onError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      clearTimeout(lost);
      inFlight.delete(request);
    }
  };

  return {
    now,
    discardPending: order.discardPending,
    start: () => {
      void now();
      timer ??= setInterval(() => {
        if (inFlight.size === 0) void now();
      }, everyMs);
    },
    stop: () => {
      inFlight.forEach(cut);
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
