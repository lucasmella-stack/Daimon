// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logger } from "../app/logger";
import { usePwa } from "./usePwa";

const cause = new Error("no se puede");
const put = (name: string, value: unknown) => Object.defineProperty(navigator, name, { value, configurable: true });

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.spyOn(logger, "warn").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  put("storage", undefined);
  put("wakeLock", undefined);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("usePwa: lo que falla queda en el registro", () => {
  it("saber si el guardado es permanente", async () => {
    put("storage", { persisted: () => Promise.reject(cause) });
    renderHook(() => usePwa());
    await waitFor(() => expect(logger.warn).toHaveBeenCalledWith(expect.any(String), cause));
  });

  it("dejar la pantalla prendida", async () => {
    put("wakeLock", { request: () => Promise.reject(cause) });
    const { result } = renderHook(() => usePwa());
    expect(await act(() => result.current.acquireWakeLock())).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(expect.any(String), cause);
  });

  it("soltarla", async () => {
    put("wakeLock", { request: async () => ({ released: false, addEventListener: () => {}, release: () => Promise.reject(cause) }) });
    const { result } = renderHook(() => usePwa());
    await act(() => result.current.acquireWakeLock());
    await act(() => result.current.releaseWakeLock());
    expect(logger.warn).toHaveBeenCalledWith(expect.any(String), cause);
  });
});
