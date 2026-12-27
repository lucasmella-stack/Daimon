// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HablationxEvent } from "@daimon/core";

import { useHablationxChat, type HablationxChatClient } from "./useHablationxChat";

/** Un host de mentira: guarda lo que se le pidió y deja emitir eventos a mano. */
function fakeClient() {
  let emit: (event: HablationxEvent) => void = () => {};
  let ids = 0;
  const client: HablationxChatClient = {
    create: vi.fn(async () => ({ session_id: `hx_${++ids}`, config: {} as never })),
    events: vi.fn(
      (_id: string, onEvent: (event: HablationxEvent) => void) =>
        new Promise<void>(() => {
          emit = onEvent;
        }),
    ),
    say: vi.fn(async () => ({ ok: true })),
    stop: vi.fn(async () => ({ stopped: true })),
    confirm: vi.fn(async () => ({ ok: true, accepted: true })),
    frame: vi.fn(async () => new Blob()),
  };
  return { client, emit: (event: HablationxEvent) => emit(event) };
}

afterEach(cleanup);

describe("useHablationxChat", () => {
  it("lo que se escribe abre una sesión de Hablationx y le llega como pedido", async () => {
    const fake = fakeClient();
    const { result } = renderHook(() => useHablationxChat("#4fe08a", "plan_then_act", fake.client));
    await act(async () => {
      await result.current.send("buscá en internet el clima");
    });
    expect(fake.client.create).toHaveBeenCalledWith(expect.objectContaining({ accent: "#4fe08a", level: "plan_then_act" }));
    expect(fake.client.say).toHaveBeenCalledWith("hx_1", "buscá en internet el clima");
    expect(result.current.active).toBe(true);
  });

  it("dos pedidos seguidos van a la misma sesión, no abren dos", async () => {
    const fake = fakeClient();
    const { result } = renderHook(() => useHablationxChat("#4fe08a", "plan_then_act", fake.client));
    await act(async () => {
      await Promise.all([result.current.send("abrí el navegador"), result.current.send("buscá el clima")]);
    });
    expect(fake.client.create).toHaveBeenCalledTimes(1);
    expect(fake.client.say).toHaveBeenCalledTimes(2);
  });

  it("muestra lo que dice y hace Daimon, nunca el JSON del modelo", async () => {
    const fake = fakeClient();
    const { result } = renderHook(() => useHablationxChat("#4fe08a", "plan_then_act", fake.client));
    await act(async () => {
      await result.current.send("buscá el clima");
    });
    act(() => {
      fake.emit({ kind: "action.start", description: "Clic en Firefox" });
      fake.emit({ kind: "said", text: "Abro el navegador." });
      fake.emit({ kind: "tool.call", text: '{"thought":"..."}' });
    });
    expect(result.current.lines.map((line) => [line.kind, line.text])).toEqual([
      ["user", "buscá el clima"],
      ["action", "Clic en Firefox"],
      ["daimon", "Abro el navegador."],
    ]);
  });

  it("lo que dice no se cuenta dos veces: la acción de decir o terminar no es una línea aparte", async () => {
    const fake = fakeClient();
    const { result } = renderHook(() => useHablationxChat("#4fe08a", "plan_then_act", fake.client));
    await act(async () => {
      await result.current.send("qué ventana está al frente");
    });
    act(() => {
      fake.emit({ kind: "action.start", tool: "done", description: "Terminar: Al frente está el editor." });
      fake.emit({ kind: "action.start", tool: "say", description: "Decir: Al frente está el editor." });
      fake.emit({ kind: "done", text: "Al frente está el editor." });
    });
    expect(result.current.lines.map((line) => line.text)).toEqual(["qué ventana está al frente", "Al frente está el editor."]);
  });

  it("si cortaste con el mouse, lo dice y el próximo pedido abre otra sesión", async () => {
    const fake = fakeClient();
    const { result } = renderHook(() => useHablationxChat("#4fe08a", "plan_then_act", fake.client));
    await act(async () => {
      await result.current.send("abrí el navegador");
    });
    act(() => fake.emit({ kind: "session.closed", reason: "user" }));
    await waitFor(() => expect(result.current.active).toBe(false));
    expect(result.current.lines.at(-1)?.text).toContain("Cortaste vos");
    await act(async () => {
      await result.current.send("seguí");
    });
    expect(fake.client.create).toHaveBeenCalledTimes(2);
    expect(fake.client.say).toHaveBeenLastCalledWith("hx_2", "seguí");
  });

  it("lo sensible pregunta y el Sí llega a la sesión", async () => {
    const fake = fakeClient();
    const { result } = renderHook(() => useHablationxChat("#4fe08a", "confirm_each", fake.client));
    await act(async () => {
      await result.current.send("guardá");
    });
    act(() => fake.emit({ kind: "confirm", id: "c1", description: "Presionar ctrl+s" }));
    expect(result.current.confirm).toEqual({ id: "c1", text: "Presionar ctrl+s" });
    await act(async () => {
      await result.current.answer(true);
    });
    expect(fake.client.confirm).toHaveBeenCalledWith("hx_1", true, "c1");
    expect(result.current.confirm).toBeNull();
  });

  it("si llega al tope de pasos lo dice, en vez de quedarse quieto callado", async () => {
    const fake = fakeClient();
    const { result } = renderHook(() => useHablationxChat("#4fe08a", "plan_then_act", fake.client));
    await act(async () => {
      await result.current.send("buscá el clima");
    });
    act(() => fake.emit({ kind: "limit", text: "Llegué al tope de 30 turnos." }));
    expect(result.current.lines.at(-1)?.text).toBe("Llegué al tope de 30 turnos.");
  });

  it("si otra entrada (el átomo, el Equipo) se queda con la pantalla, lo dice", async () => {
    const fake = fakeClient();
    const { result } = renderHook(() => useHablationxChat("#4fe08a", "plan_then_act", fake.client));
    await act(async () => {
      await result.current.send("buscá el clima");
    });
    act(() => fake.emit({ kind: "session.closed", reason: "replaced" }));
    expect(result.current.active).toBe(false);
    expect(result.current.lines.at(-1)?.text).toContain("otro lado");
  });

  it("si el Sí no llega al host, lo dice en vez de borrar la pregunta en silencio", async () => {
    const fake = fakeClient();
    fake.client.confirm = vi.fn(async () => {
      throw new Error("host caído");
    });
    const { result } = renderHook(() => useHablationxChat("#4fe08a", "confirm_each", fake.client));
    await act(async () => {
      await result.current.send("guardá");
    });
    act(() => fake.emit({ kind: "confirm", id: "c1", description: "Presionar ctrl+s" }));
    await act(async () => {
      await result.current.answer(true);
    });
    expect(result.current.lines.at(-1)).toMatchObject({ kind: "error" });
    expect(result.current.lines.at(-1)?.text).toContain("no llegó a Daimon");
    expect(result.current.confirm).toEqual({ id: "c1", text: "Presionar ctrl+s" });
  });

  it("si el host no abre la sesión, lo dice en vez de quedarse callado", async () => {
    const fake = fakeClient();
    fake.client.create = vi.fn(async () => {
      throw new Error("No se pudo abrir Hablationx");
    });
    const { result } = renderHook(() => useHablationxChat("#4fe08a", "plan_then_act", fake.client));
    await act(async () => {
      await result.current.send("abrí el navegador");
    });
    expect(result.current.active).toBe(false);
    expect(result.current.lines.at(-1)).toMatchObject({ kind: "error", text: "No se pudo abrir Hablationx" });
  });

  it("si se cierra el panel mientras abre, la sesión que llega tarde se corta", async () => {
    const fake = fakeClient();
    let resolveCreate: (value: { session_id: string; config: never }) => void = () => {};
    fake.client.create = vi.fn(
      () => new Promise<{ session_id: string; config: never }>((resolve) => (resolveCreate = resolve)),
    );
    const { result, unmount } = renderHook(() => useHablationxChat("#4fe08a", "plan_then_act", fake.client));
    let sending: Promise<void> = Promise.resolve();
    act(() => {
      sending = result.current.send("buscá el clima");
    });
    unmount();
    await act(async () => {
      resolveCreate({ session_id: "hx_tarde", config: {} as never });
      await sending;
    });
    expect(fake.client.stop).toHaveBeenCalledWith("hx_tarde");
    expect(fake.client.say).not.toHaveBeenCalled();
  });

  it("cerrar el panel corta la sesión en el host", async () => {
    const fake = fakeClient();
    const { result, unmount } = renderHook(() => useHablationxChat("#4fe08a", "plan_then_act", fake.client));
    await act(async () => {
      await result.current.send("abrí el navegador");
    });
    unmount();
    expect(fake.client.stop).toHaveBeenCalledWith("hx_1");
  });
});
