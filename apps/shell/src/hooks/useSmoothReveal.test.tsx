// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { useSmoothReveal } from "./useSmoothReveal";

const LARGO = "Mañana tenés dentista a las diez y después la reunión con Nacho.";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "setTimeout", "clearTimeout"] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// De a un cuadro: cada uno pinta y recién ahí pide el siguiente.
const frames = (n: number) => {
  for (let i = 0; i < n; i += 1) {
    act(() => {
      vi.advanceTimersByTime(16);
    });
  }
};

describe("useSmoothReveal", () => {
  it("un texto que llega de un saque se escribe de a poco hasta el final", () => {
    const { result } = renderHook(() => useSmoothReveal(LARGO));
    expect(result.current).toBe("");

    frames(3);
    expect(result.current.length).toBeGreaterThan(0);
    expect(result.current.length).toBeLessThan(LARGO.length);
    expect(LARGO.startsWith(result.current)).toBe(true);

    frames(200);
    expect(result.current).toBe(LARGO);
  });

  it("si el texto crece sin cambiar lo escrito, sigue desde donde iba", () => {
    const { result, rerender } = renderHook(({ text }) => useSmoothReveal(text), {
      initialProps: { text: "Mañana tenés" },
    });
    frames(200);
    expect(result.current).toBe("Mañana tenés");

    rerender({ text: LARGO });
    expect(result.current).toBe("Mañana tenés");
    frames(200);
    expect(result.current).toBe(LARGO);
  });

  it("si el texto cambia, empieza de cero", () => {
    const { result, rerender } = renderHook(({ text }) => useSmoothReveal(text), {
      initialProps: { text: LARGO },
    });
    frames(200);

    rerender({ text: "Otra cosa distinta." });
    expect(result.current).toBe("");
    frames(200);
    expect(result.current).toBe("Otra cosa distinta.");
  });

  it("con reducir movimiento lo muestra entero", () => {
    const matchMedia = vi.fn(() => ({ matches: true }) as unknown as MediaQueryList);
    vi.stubGlobal("matchMedia", matchMedia);
    try {
      const { result } = renderHook(() => useSmoothReveal(LARGO));
      act(() => {});
      expect(result.current).toBe(LARGO);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
