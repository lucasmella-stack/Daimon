import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LOST_MS } from "../daimon/repeat";
import { createPoller } from "./poller";

const EVERY = 8000;

/** Una PC que contesta cada pedido cuando se le dice, con lo que se le dice. */
function slowPc() {
  const asked: { signal: AbortSignal; answer: (value: string) => void; fail: (message: string) => void }[] = [];
  const load = (signal: AbortSignal) =>
    new Promise<string>((resolve, reject) => {
      asked.push({ signal, answer: resolve, fail: (message) => reject(new Error(message)) });
      signal.addEventListener("abort", () => reject(new Error("cortado")));
    });
  return { asked, load };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

describe("createPoller", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  // 28/12: con la PC cargada, cada vuelta cortaba el pedido anterior y el panel quedaba en «…».
  it("si contesta más tarde que la vuelta, igual se usa", async () => {
    const seen: string[] = [];
    const load = () => new Promise<string>((resolve) => setTimeout(() => resolve("ok"), EVERY * 1.5));
    const poller = createPoller(load, EVERY, { onData: (data) => seen.push(data), onError: (error) => seen.push(`error: ${error}`) });
    poller.start();
    await vi.advanceTimersByTimeAsync(EVERY * 4);
    poller.stop();
    expect(seen).toEqual(["ok", "ok"]);
  });

  // Android abre cinco conexiones por servidor: con más pedidos colgados, un mensaje de la Charla esperaba lugar.
  it("mientras la PC no contesta no se amontonan pedidos", async () => {
    const pc = slowPc();
    const poller = createPoller(pc.load, EVERY, { onData: () => {}, onError: () => {} });
    poller.start();
    await vi.advanceTimersByTimeAsync(EVERY * 5);
    expect(pc.asked).toHaveLength(1);
    pc.asked[0]!.fail("la PC no contesta");
    await vi.advanceTimersByTimeAsync(EVERY);
    poller.stop();
    expect(pc.asked).toHaveLength(2);
  });

  it("uno que no contesta nunca se da por perdido y se vuelve a pedir", async () => {
    const cut: AbortSignal[] = [];
    // Como `fetchStatus`, que no mira la señal: ni cortándolo termina.
    const load = (signal: AbortSignal) => {
      cut.push(signal);
      return new Promise<string>(() => {});
    };
    const poller = createPoller(load, EVERY, { onData: () => {}, onError: () => {} });
    poller.start();
    await vi.advanceTimersByTimeAsync(LOST_MS - 1);
    expect(cut).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(EVERY + 1);
    poller.stop();
    expect(cut).toHaveLength(2);
    expect(cut[0]!.aborted).toBe(true);
  });

  it("al volver a la app, uno que quedó colgado de antes no frena a los nuevos", async () => {
    let asked = 0;
    // No mira la señal: sigue esperando aunque se lo corte.
    const load = () => (++asked === 1 ? new Promise<string>(() => {}) : Promise.resolve("ok"));
    const poller = createPoller(load, EVERY, { onData: () => {}, onError: () => {} });
    poller.start();
    poller.stop();
    poller.start();
    await vi.advanceTimersByTimeAsync(EVERY * 2);
    poller.stop();
    expect(asked).toBe(4);
  });

  it("una respuesta o un error viejos no pisan a una más nueva", async () => {
    const pc = slowPc();
    const seen: string[] = [];
    const poller = createPoller(pc.load, EVERY, { onData: (data) => seen.push(data), onError: (error) => seen.push(`error: ${error}`) });
    poller.start();
    void poller.now();
    void poller.now();
    expect(pc.asked).toHaveLength(3);
    pc.asked[2]!.answer("nueva");
    await settle();
    pc.asked[0]!.answer("vieja");
    pc.asked[1]!.fail("sin respuesta");
    await settle();
    poller.stop();
    expect(seen).toEqual(["nueva"]);
  });

  it("al pasar a segundo plano corta lo que estaba en camino, y al volver pide enseguida", async () => {
    const pc = slowPc();
    const seen: string[] = [];
    const poller = createPoller(pc.load, EVERY, { onData: (data) => seen.push(data), onError: (error) => seen.push(`error: ${error}`) });
    poller.start();
    poller.stop();
    await vi.advanceTimersByTimeAsync(EVERY * 3);
    expect(pc.asked[0]!.signal.aborted).toBe(true);
    expect(pc.asked).toHaveLength(1);
    expect(seen).toEqual([]);
    poller.start();
    expect(pc.asked).toHaveLength(2);
    pc.asked[1]!.answer("de vuelta");
    await settle();
    poller.stop();
    expect(seen).toEqual(["de vuelta"]);
  });

  it("después de un cambio hecho acá, lo que ya había salido no vale", async () => {
    const pc = slowPc();
    const seen: string[] = [];
    const poller = createPoller(pc.load, EVERY, { onData: (data) => seen.push(data), onError: () => {} });
    poller.start();
    poller.discardPending();
    const after = poller.now();
    pc.asked[0]!.answer("como estaba");
    pc.asked[1]!.answer("como quedó");
    await after;
    poller.stop();
    expect(seen).toEqual(["como quedó"]);
  });
});
