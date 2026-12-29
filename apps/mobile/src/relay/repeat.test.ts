import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LOST_MS, repeat } from "./repeat";

const EVERY = 2000;

describe("repeat", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("pide una vez por vuelta mientras le contestan", async () => {
    const ask = vi.fn(() => Promise.resolve());
    const stop = repeat(ask, EVERY);
    expect(ask).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(EVERY * 3);
    expect(ask).toHaveBeenCalledTimes(3);
    stop();
    await vi.advanceTimersByTimeAsync(EVERY * 3);
    expect(ask).toHaveBeenCalledTimes(3);
  });

  // Android abre cinco conexiones por servidor: con algo trabajando y poca señal, a los 10 s un mensaje hacía cola.
  it("mientras el anterior no volvió no sale otro", async () => {
    let answer = () => {};
    const ask = vi.fn(() => new Promise<void>((resolve) => (answer = resolve)));
    const stop = repeat(ask, EVERY);
    await vi.advanceTimersByTimeAsync(EVERY * 10);
    expect(ask).toHaveBeenCalledTimes(1);
    answer();
    await vi.advanceTimersByTimeAsync(EVERY);
    stop();
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("uno que no vuelve nunca se da por perdido, y si vuelve tarde no libera al que está en camino", async () => {
    const answers: (() => void)[] = [];
    const ask = vi.fn(() => new Promise<void>((resolve) => answers.push(resolve)));
    const stop = repeat(ask, EVERY);
    await vi.advanceTimersByTimeAsync(EVERY + LOST_MS + EVERY);
    expect(ask).toHaveBeenCalledTimes(2);
    answers[0]!();
    await vi.advanceTimersByTimeAsync(EVERY * 5);
    stop();
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("al cerrar la pantalla con uno en camino no queda ningún reloj andando", async () => {
    const stop = repeat(() => new Promise<void>(() => {}), EVERY);
    await vi.advanceTimersByTimeAsync(EVERY);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("si uno falla, lo anota y sigue", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const ask = vi.fn(() => Promise.reject(new Error("sin red")));
    const stop = repeat(ask, EVERY);
    await vi.advanceTimersByTimeAsync(EVERY * 2);
    stop();
    expect(ask).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
