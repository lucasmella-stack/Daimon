// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { useAppAlFrente } from "./useAppAlFrente";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useAppAlFrente: si la ventana de la app está al frente", () => {
  it("arranca con el foco que tenga la ventana y sigue al foco", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { result } = renderHook(() => useAppAlFrente());
    expect(result.current).toBe(true);
    act(() => void window.dispatchEvent(new Event("blur")));
    expect(result.current).toBe(false);
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(result.current).toBe(true);
  });

  it("escondida (minimizada) no está al frente aunque no haya llegado el blur", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { result } = renderHook(() => useAppAlFrente());
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(result.current).toBe(false);
  });
});
