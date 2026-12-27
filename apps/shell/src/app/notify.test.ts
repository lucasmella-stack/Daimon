// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import { confirmAction, dismissNotice, notify, promptText, resolveConfirm, resolvePrompt, useConfirm, useNotices, usePrompt, __resetNotifyForTests } from "./notify";
import { renderHook, act } from "@testing-library/react";

beforeEach(() => {
  __resetNotifyForTests();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("notify", () => {
  it("agrega un aviso info y lo descarta solo a los 4s", () => {
    const { result } = renderHook(() => useNotices());
    let id = 0;
    act(() => {
      id = notify("hola");
    });
    expect(result.current.some((n) => n.id === id && n.message === "hola")).toBe(true);
    act(() => {
      vi.advanceTimersByTime(3999);
    });
    expect(result.current.some((n) => n.id === id)).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.some((n) => n.id === id)).toBe(false);
  });

  it("un error vive 7s y se puede descartar a mano", () => {
    const { result } = renderHook(() => useNotices());
    let id = 0;
    act(() => {
      id = notify("falló", "error");
    });
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(result.current.some((n) => n.id === id)).toBe(true);
    act(() => {
      dismissNotice(id);
    });
    expect(result.current.some((n) => n.id === id)).toBe(false);
  });

  it("un error se descarta solo a los 7s", () => {
    const { result } = renderHook(() => useNotices());
    let id = 0;
    act(() => {
      id = notify("falló", "error");
    });
    act(() => {
      vi.advanceTimersByTime(6999);
    });
    expect(result.current.some((n) => n.id === id)).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.some((n) => n.id === id)).toBe(false);
  });
});

describe("confirmAction", () => {
  it("resuelve true/false según cómo se cierre", async () => {
    const { result } = renderHook(() => useConfirm());
    let promise: Promise<boolean> | null = null;
    act(() => {
      promise = confirmAction({ title: "¿Eliminar?" });
    });
    expect(result.current?.title).toBe("¿Eliminar?");
    await act(async () => {
      resolveConfirm(true);
      await expect(promise).resolves.toBe(true);
    });
  });

  it("sólo una confirmación abierta: la anterior resuelve false", async () => {
    let first: Promise<boolean> | null = null;
    let second: Promise<boolean> | null = null;
    act(() => {
      first = confirmAction({ title: "primera" });
    });
    act(() => {
      second = confirmAction({ title: "segunda" });
    });
    await expect(first).resolves.toBe(false);
    // Limpieza: cerrar la segunda para no fugar estado entre tests.
    act(() => {
      resolveConfirm(false);
    });
    await expect(second).resolves.toBe(false);
  });
});

describe("promptText", () => {
  it("abre el prompt y resuelve el texto ingresado", async () => {
    const { result } = renderHook(() => usePrompt());
    let promise: Promise<string | null> | null = null;
    act(() => {
      promise = promptText({ title: "Nuevo nombre/ruta:", initial: "viejo.txt" });
    });
    expect(result.current).toMatchObject({
      title: "Nuevo nombre/ruta:",
      initial: "viejo.txt",
    });
    act(() => {
      resolvePrompt("nuevo.txt");
    });
    await expect(promise).resolves.toBe("nuevo.txt");
    expect(result.current).toBeNull();
  });

  it("cancelar resuelve null aunque haya texto inicial", async () => {
    const { result } = renderHook(() => usePrompt());
    let promise: Promise<string | null> | null = null;
    act(() => {
      promise = promptText({ title: "¿Nombre?", initial: "algo" });
    });
    act(() => {
      resolvePrompt(null);
    });
    await expect(promise).resolves.toBeNull();
    expect(result.current).toBeNull();
  });

  it("sólo un prompt abierto: el anterior resuelve null", async () => {
    let first: Promise<string | null> | null = null;
    let second: Promise<string | null> | null = null;
    act(() => {
      first = promptText({ title: "primero" });
    });
    act(() => {
      second = promptText({ title: "segundo" });
    });
    await expect(first).resolves.toBeNull();
    // Limpieza: cerrar el segundo para no fugar estado entre tests.
    act(() => {
      resolvePrompt(null);
    });
    await expect(second).resolves.toBeNull();
  });

  it("resolvePrompt sin prompt abierto no rompe", () => {
    expect(() => resolvePrompt("x")).not.toThrow();
  });

  it("__resetNotifyForTests limpia el prompt pendiente", () => {
    const { result } = renderHook(() => usePrompt());
    act(() => {
      void promptText({ title: "pendiente" });
    });
    act(() => {
      __resetNotifyForTests();
    });
    expect(result.current).toBeNull();
  });
});
