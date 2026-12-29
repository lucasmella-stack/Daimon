// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useScreenDictation } from "./useScreenDictation";

const mic = vi.hoisted(() => ({ open: 0, started: 0, ready: () => {} }));
vi.mock("../voice/sttRoute", () => ({
  loadSttRoute: () => new Promise<void>((resolve) => (mic.ready = resolve)),
  sttBaseUrl: () => "",
  sttHeaders: () => ({}),
  sttIsCloud: () => false,
}));
vi.mock("../voice/WhisperSTT", () => ({
  WhisperSTT: class {
    async start() {
      mic.started += 1;
      mic.open += 1;
      return true;
    }
    async stop() {
      mic.open -= 1;
    }
  },
}));

const live = { onPartial: vi.fn(), onSettled: vi.fn() };
const mount = () => renderHook(() => useScreenDictation(() => {}, live as never, () => {}));
const ready = () => act(async () => mic.ready());

beforeEach(() => {
  mic.open = 0;
  mic.started = 0;
  live.onSettled.mockClear();
});
afterEach(cleanup);

describe("useScreenDictation", () => {
  it("el mismo botón abre y cierra el micrófono", async () => {
    const { result } = mount();
    act(() => void result.current.toggle());
    await ready();
    expect(mic.open).toBe(1);
    await act(() => result.current.toggle());
    expect(mic.open).toBe(0);
    expect(result.current.dictating).toBe(false);
  });

  it("cerrar la caja mientras se prepara no deja el micrófono abierto", async () => {
    const { result, unmount } = mount();
    act(() => void result.current.toggle());
    unmount();
    await ready();
    expect(mic.started).toBe(0);
  });

  it("tocarlo de nuevo mientras se prepara lo corta, y la caja queda libre para mandar", async () => {
    const { result } = mount();
    act(() => void result.current.toggle());
    await act(() => result.current.toggle());
    await ready();
    expect(mic.started).toBe(0);
    expect(result.current.dictating).toBe(false);
    expect(live.onSettled).toHaveBeenCalledTimes(1);
  });
});
