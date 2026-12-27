// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HablationxEvent } from "@daimon/core";

import { CREATE_TIMEOUT_MS, useHablationx, type HablationxDeps } from "./useHablationx";
import { float32ToPcm16Base64 } from "../voice/hablationxMic";

/** Un host de mentira: guarda lo que se le pidió y deja emitir eventos a mano. */
function fakeDeps() {
  let emit: (event: HablationxEvent) => void = () => {};
  let endStream: () => void = () => {};
  const micStop = vi.fn();
  let onChunk: (pcm: string) => void = () => {};
  const deps: HablationxDeps = {
    client: {
      create: vi.fn(async () => ({ session_id: "hx_1", config: {} as never })),
      events: vi.fn(
        (_id: string, onEvent: (event: HablationxEvent) => void) =>
          new Promise<void>((resolve) => {
            emit = onEvent;
            endStream = resolve;
          }),
      ),
      audio: vi.fn(async () => ({ ok: true, listening: false })),
      stop: vi.fn(async () => ({ stopped: true })),
      confirm: vi.fn(async () => ({ ok: true, accepted: true })),
    },
    openMic: vi.fn(async (cb: (pcm: string) => void) => {
      onChunk = cb;
      return { stop: micStop };
    }),
  };
  return {
    deps,
    micStop,
    emit: (event: HablationxEvent) => emit(event),
    endStream: () => endStream(),
    speak: (pcm: string) => onChunk(pcm),
  };
}

afterEach(cleanup);

describe("useHablationx", () => {
  it("al tocar el átomo abre la sesión con el color de ojos y el nivel, y manda la voz", async () => {
    const fake = fakeDeps();
    const { result } = renderHook(() => useHablationx("#4fe08a", "plan_then_act", fake.deps));
    await act(async () => {
      await result.current.start();
    });
    expect(fake.deps.client.create).toHaveBeenCalledWith(
      expect.objectContaining({ accent: "#4fe08a", level: "plan_then_act" }),
    );
    expect(result.current.active).toBe(true);
    fake.speak("AAAA");
    expect(fake.deps.client.audio).toHaveBeenCalledWith("hx_1", "AAAA");
  });

  it("cuando la sesión se cierra («cortá») suelta el micrófono y vuelve el monitorcito", async () => {
    const fake = fakeDeps();
    const { result } = renderHook(() => useHablationx("#4fe08a", "plan_then_act", fake.deps));
    await act(async () => {
      await result.current.start();
    });
    act(() => fake.emit({ kind: "session.closed", reason: "user" }));
    await waitFor(() => expect(result.current.active).toBe(false));
    expect(fake.micStop).toHaveBeenCalled();
  });

  it("si el host la cierra porque se cortó la captura, se apaga y dice por qué", async () => {
    const fake = fakeDeps();
    const { result } = renderHook(() => useHablationx("#4fe08a", "plan_then_act", fake.deps));
    await act(async () => {
      await result.current.start();
    });
    act(() => fake.emit({ kind: "session.closed", reason: "source" }));
    await waitFor(() => expect(result.current.active).toBe(false));
    expect(result.current.error).toContain("captura");
  });

  it("si se cerró la capa del cursor, se apaga y dice por qué", async () => {
    const fake = fakeDeps();
    const { result } = renderHook(() => useHablationx("#4fe08a", "plan_then_act", fake.deps));
    await act(async () => {
      await result.current.start();
    });
    act(() => fake.emit({ kind: "session.closed", reason: "overlay" }));
    await waitFor(() => expect(result.current.active).toBe(false));
    expect(result.current.error).toContain("cursor");
  });

  it("si otra entrada (el chat, el Equipo) se queda con la pantalla, se apaga y dice por qué", async () => {
    const fake = fakeDeps();
    const { result } = renderHook(() => useHablationx("#4fe08a", "plan_then_act", fake.deps));
    await act(async () => {
      await result.current.start();
    });
    act(() => fake.emit({ kind: "session.closed", reason: "replaced" }));
    await waitFor(() => expect(result.current.active).toBe(false));
    expect(result.current.error).toContain("otro lado");
  });

  it("si se corta el canal de eventos también se apaga, para no quedar sin monitor", async () => {
    const fake = fakeDeps();
    const { result } = renderHook(() => useHablationx("#4fe08a", "plan_then_act", fake.deps));
    await act(async () => {
      await result.current.start();
    });
    await act(async () => {
      fake.endStream();
    });
    await waitFor(() => expect(result.current.active).toBe(false));
    expect(fake.micStop).toHaveBeenCalled();
    // Y le avisa al host: si no, la sesión seguía viva allá sin nadie que la viera (/optimus 17/12).
    expect(fake.deps.client.stop).toHaveBeenCalledWith("hx_1");
  });

  it("si llega al tope de pasos lo dice", async () => {
    const fake = fakeDeps();
    const { result } = renderHook(() => useHablationx("#4fe08a", "plan_then_act", fake.deps));
    await act(async () => {
      await result.current.start();
    });
    act(() => fake.emit({ kind: "limit", text: "Llegué al tope de 30 turnos." }));
    expect(result.current.error).toBe("Llegué al tope de 30 turnos.");
  });

  it("un error del turno se muestra en vez de quedar mudo", async () => {
    const fake = fakeDeps();
    const { result } = renderHook(() => useHablationx("#4fe08a", "plan_then_act", fake.deps));
    await act(async () => {
      await result.current.start();
    });
    act(() => fake.emit({ kind: "model.error", text: "el modelo contestó 400" }));
    expect(result.current.error).toContain("400");
    expect(result.current.active).toBe(true);
  });

  it("si la pantallita se cierra mientras se pide el micrófono, el micrófono no queda abierto", async () => {
    const fake = fakeDeps();
    let grant: () => void = () => {};
    fake.deps.openMic = vi.fn(
      () =>
        new Promise<{ stop: () => void }>((resolve) => {
          grant = () => resolve({ stop: fake.micStop });
        }),
    );
    const { result, unmount } = renderHook(() => useHablationx("#4fe08a", "plan_then_act", fake.deps));
    let starting: Promise<void> = Promise.resolve();
    act(() => {
      starting = result.current.start();
    });
    await waitFor(() => expect(fake.deps.openMic).toHaveBeenCalled());
    unmount();
    await act(async () => {
      grant();
      await starting;
    });
    expect(fake.micStop).toHaveBeenCalled();
    expect(fake.deps.client.events).not.toHaveBeenCalled();
  });

  it("si la pantallita se cierra mientras abre, la sesión que llega tarde se corta", async () => {
    const fake = fakeDeps();
    let resolveCreate: (value: { session_id: string; config: never }) => void = () => {};
    fake.deps.client.create = vi.fn(
        () => new Promise<{ session_id: string; config: never }>((resolve) => (resolveCreate = resolve)),
      );
    const { result, unmount } = renderHook(() => useHablationx("#4fe08a", "plan_then_act", fake.deps));
    let starting: Promise<void> = Promise.resolve();
    act(() => {
      starting = result.current.start();
    });
    unmount();
    await act(async () => {
      resolveCreate({ session_id: "hx_tarde", config: {} as never });
      await starting;
    });
    expect(fake.deps.client.stop).toHaveBeenCalledWith("hx_tarde");
    expect(fake.deps.openMic).not.toHaveBeenCalled();
  });

  it("si el host abre después del plazo, esa sesión se corta en vez de quedar sola", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fake = fakeDeps();
      let resolveCreate: (value: { session_id: string; config: never }) => void = () => {};
      fake.deps.client.create = vi.fn(
        () => new Promise<{ session_id: string; config: never }>((resolve) => (resolveCreate = resolve)),
      );
      const { result } = renderHook(() => useHablationx("#4fe08a", "plan_then_act", fake.deps));
      let starting: Promise<void> = Promise.resolve();
      act(() => {
        starting = result.current.start();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(CREATE_TIMEOUT_MS + 100);
        await starting;
      });
      await act(async () => {
        resolveCreate({ session_id: "hx_tarde", config: {} as never });
        await Promise.resolve();
      });
      await waitFor(() => expect(fake.deps.client.stop).toHaveBeenCalledWith("hx_tarde"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("si el host no contesta al abrir, el átomo no queda trabado en «Abriendo…»", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fake = fakeDeps();
      fake.deps.client.create = vi.fn(() => new Promise<never>(() => {}));
      const { result } = renderHook(() => useHablationx("#4fe08a", "plan_then_act", fake.deps));
      let starting: Promise<void> = Promise.resolve();
      act(() => {
        starting = result.current.start();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(CREATE_TIMEOUT_MS + 100);
        await starting;
      });
      expect(result.current.starting).toBe(false);
      expect(result.current.error).toContain("no contestó");
    } finally {
      vi.useRealTimers();
    }
  });

  it("una confirmación se muestra y el Sí llega al host con su id", async () => {
    const fake = fakeDeps();
    const { result } = renderHook(() => useHablationx("#4fe08a", "plan_then_act", fake.deps));
    await act(async () => {
      await result.current.start();
    });
    act(() => fake.emit({ kind: "confirm", id: "c9", description: "Clic en Enviar" }));
    expect(result.current.confirm).toEqual({ id: "c9", text: "Clic en Enviar" });
    await act(async () => {
      await result.current.answer(true);
    });
    expect(fake.deps.client.confirm).toHaveBeenCalledWith("hx_1", true, "c9");
    expect(result.current.confirm).toBeNull();
  });

  it("si no se pudo abrir el micrófono cierra la sesión y dice por qué", async () => {
    const fake = fakeDeps();
    fake.deps.openMic = vi.fn(async () => {
      throw new Error("El micrófono no contestó.");
    });
    const { result } = renderHook(() => useHablationx("#4fe08a", "plan_then_act", fake.deps));
    await act(async () => {
      await result.current.start();
    });
    expect(result.current.active).toBe(false);
    expect(result.current.error).toContain("micrófono");
    expect(fake.deps.client.stop).toHaveBeenCalledWith("hx_1");
  });

  it("cortar desde la pantallita (el No de una pregunta, o al cerrarla) avisa al host", async () => {
    const fake = fakeDeps();
    const { result } = renderHook(() => useHablationx("#4fe08a", "plan_then_act", fake.deps));
    await act(async () => {
      await result.current.start();
    });
    await act(async () => {
      await result.current.stop();
    });
    expect(fake.deps.client.stop).toHaveBeenCalledWith("hx_1");
    expect(result.current.active).toBe(false);
  });
});

describe("float32ToPcm16Base64", () => {
  it("lleva −1..1 a 16 bits little-endian", () => {
    const b64 = float32ToPcm16Base64(new Float32Array([0, 1, -1, 2]));
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    expect([0, 1, 2, 3].map((i) => view.getInt16(i * 2, true))).toEqual([0, 32767, -32768, 32767]);
  });
});
