// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SETTLE_MS, useMessageQueue, type QueuedMessage } from "./useMessageQueue";

describe("useMessageQueue", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setup = (initial: { chat: boolean; work: boolean }) => {
    const sent: QueuedMessage[] = [];
    const deliver = vi.fn(async (message: QueuedMessage) => {
      sent.push(message);
    });
    const hook = renderHook(({ busy }) => useMessageQueue(busy, deliver), { initialProps: { busy: initial } });
    return { hook, sent, deliver };
  };

  it("mientras piensa, el mensaje espera y sale solo cuando termina", async () => {
    const { hook, sent } = setup({ chat: true, work: false });
    act(() => hook.result.current.enqueue("y además esto", "chat"));
    expect(hook.result.current.queue.map((m) => m.text)).toEqual(["y además esto"]);
    expect(sent).toEqual([]);
    await act(async () => hook.rerender({ busy: { chat: false, work: false } }));
    expect(sent.map((m) => m.text)).toEqual(["y además esto"]);
    expect(hook.result.current.queue).toEqual([]);
  });

  it("de a uno y en orden: el segundo espera a que el primero termine", async () => {
    const { hook, sent } = setup({ chat: true, work: false });
    act(() => {
      hook.result.current.enqueue("uno", "chat");
      hook.result.current.enqueue("dos", "chat");
    });
    await act(async () => hook.rerender({ busy: { chat: false, work: false } }));
    expect(sent.map((m) => m.text)).toEqual(["uno"]);
    // El primero arrancó: se lo ve pensando.
    await act(async () => hook.rerender({ busy: { chat: true, work: false } }));
    expect(sent.map((m) => m.text)).toEqual(["uno"]);
    await act(async () => hook.rerender({ busy: { chat: false, work: false } }));
    expect(sent.map((m) => m.text)).toEqual(["uno", "dos"]);
  });

  it("si el primero no llega a verse en curso, el siguiente sale igual después de un rato", async () => {
    const { hook, sent } = setup({ chat: true, work: false });
    act(() => {
      hook.result.current.enqueue("uno", "chat");
      hook.result.current.enqueue("dos", "chat");
    });
    await act(async () => hook.rerender({ busy: { chat: false, work: false } }));
    expect(sent.map((m) => m.text)).toEqual(["uno"]);
    await act(async () => vi.advanceTimersByTime(SETTLE_MS - 1));
    expect(sent.map((m) => m.text)).toEqual(["uno"]);
    await act(async () => vi.advanceTimersByTime(2));
    expect(sent.map((m) => m.text)).toEqual(["uno", "dos"]);
  });

  it("un pedido de Work espera a Work aunque el chat esté libre", async () => {
    const { hook, sent } = setup({ chat: false, work: true });
    act(() => hook.result.current.enqueue("cambiá el título", "work"));
    await act(async () => hook.rerender({ busy: { chat: false, work: true } }));
    expect(sent).toEqual([]);
    await act(async () => hook.rerender({ busy: { chat: false, work: false } }));
    expect(sent).toEqual([expect.objectContaining({ text: "cambiá el título", mode: "work" })]);
  });

  it("uno quitado de la cola no sale, y uno tomado vuelve para corregirlo", async () => {
    const { hook, sent } = setup({ chat: true, work: false });
    act(() => {
      hook.result.current.enqueue("uno", "chat");
      hook.result.current.enqueue("dos", "chat");
    });
    const [uno, dos] = hook.result.current.queue;
    act(() => hook.result.current.remove(uno!.id));
    let taken: QueuedMessage | null = null;
    act(() => {
      taken = hook.result.current.take(dos!.id);
    });
    expect(taken).toEqual(expect.objectContaining({ text: "dos" }));
    await act(async () => hook.rerender({ busy: { chat: false, work: false } }));
    expect(sent).toEqual([]);
  });

  it("si entregar falla, la cola sigue con el próximo", async () => {
    const sent: string[] = [];
    const deliver = vi.fn(async (message: QueuedMessage) => {
      sent.push(message.text);
      if (message.text === "uno") throw new Error("se cayó");
    });
    const hook = renderHook(({ busy }) => useMessageQueue(busy, deliver), {
      initialProps: { busy: { chat: true, work: false } },
    });
    act(() => {
      hook.result.current.enqueue("uno", "chat");
      hook.result.current.enqueue("dos", "chat");
    });
    await act(async () => hook.rerender({ busy: { chat: false, work: false } }));
    await act(async () => vi.advanceTimersByTime(SETTLE_MS + 1));
    expect(sent).toEqual(["uno", "dos"]);
  });

  it("al cambiar de chat, lo que esperaba no sale en el nuevo: vuelve a quien lo escribió (16/12)", async () => {
    const sent: QueuedMessage[] = [];
    const dropped: QueuedMessage[][] = [];
    const deliver = vi.fn(async (message: QueuedMessage) => {
      sent.push(message);
    });
    const hook = renderHook(
      ({ busy, thread }) => useMessageQueue(busy, deliver, thread, (messages) => dropped.push(messages)),
      { initialProps: { busy: { chat: true, work: false }, thread: 0 } },
    );
    act(() => hook.result.current.enqueue("y además esto", "chat"));
    // «Nuevo chat»: el turno se corta (deja de pensar) y cambia la conversación a la vez.
    await act(async () => hook.rerender({ busy: { chat: false, work: false }, thread: 1 }));
    await act(async () => vi.advanceTimersByTime(SETTLE_MS * 2));
    expect(sent).toEqual([]);
    expect(hook.result.current.queue).toEqual([]);
    expect(dropped.map((batch) => batch.map((m) => m.text))).toEqual([["y además esto"]]);
  });
});
