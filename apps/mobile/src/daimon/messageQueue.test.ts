import { describe, expect, it, vi } from "vitest";

import { MessageQueue, type QueuedMessage } from "./messageQueue";

function deferred() {
  let resolve: (ok: boolean) => void = () => {};
  const promise = new Promise<boolean>((r) => (resolve = r));
  return { promise, resolve };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("la cola de mensajes mientras Daimon contesta (como el escritorio, 20/12)", () => {
  it("mientras está ocupado espera, y al quedar libre salen en orden, de a uno", async () => {
    const sent: string[] = [];
    const turns: Array<ReturnType<typeof deferred>> = [];
    const queue = new MessageQueue({
      deliver: (m) => {
        sent.push(m.text);
        const turn = deferred();
        turns.push(turn);
        return turn.promise;
      },
    });
    queue.enqueue("uno", null);
    queue.enqueue("dos", null);
    await flush();
    expect(sent).toEqual([]);

    queue.setIdle(true);
    await flush();
    expect(sent).toEqual(["uno"]);
    expect(queue.items.map((m) => m.text)).toEqual(["dos"]);

    turns[0]!.resolve(true);
    await flush();
    expect(sent).toEqual(["uno", "dos"]);
    turns[1]!.resolve(true);
    await flush();
    expect(queue.items).toEqual([]);
  });

  it("corregir saca el mensaje de la cola y lo devuelve; la ✕ lo borra", () => {
    const queue = new MessageQueue({ deliver: async () => true });
    queue.enqueue("con error", "data:foto");
    queue.enqueue("otro", null);
    const [first, second] = queue.items as [QueuedMessage, QueuedMessage];
    expect(queue.take(first.id)).toMatchObject({ text: "con error", image: "data:foto" });
    queue.remove(second.id);
    expect(queue.items).toEqual([]);
    expect(queue.take("no-existe")).toBeNull();
  });

  it("si uno no sale, ése y los que esperaban vuelven a quien escribió", async () => {
    const onFailed = vi.fn<(items: QueuedMessage[]) => void>();
    const queue = new MessageQueue({ deliver: async (m) => m.text !== "falla", onFailed });
    queue.enqueue("falla", null);
    queue.enqueue("después", null);
    queue.setIdle(true);
    await flush();
    expect(onFailed.mock.calls[0]![0].map((m) => m.text)).toEqual(["falla", "después"]);
    expect(queue.items).toEqual([]);
  });

  it("al cambiar de charla no sale nada en la nueva: lo que esperaba se devuelve", async () => {
    const deliver = vi.fn(async () => true);
    const queue = new MessageQueue({ deliver });
    queue.enqueue("para la vieja", null);
    expect(queue.drop().map((m) => m.text)).toEqual(["para la vieja"]);
    queue.setIdle(true);
    await flush();
    expect(deliver).not.toHaveBeenCalled();
  });

  it("avisa cada cambio para redibujar", () => {
    const onChange = vi.fn();
    const queue = new MessageQueue({ deliver: async () => true, onChange });
    queue.enqueue("hola", null);
    expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ text: "hola" })]);
  });

  it("lo que falla de la charla vieja no vuelve, y lo de la nueva sale después", async () => {
    const turns: Array<ReturnType<typeof deferred>> = [];
    const sent: string[] = [];
    const onFailed = vi.fn();
    const queue = new MessageQueue({
      deliver: (m) => {
        sent.push(m.text);
        const turn = deferred();
        turns.push(turn);
        return turn.promise;
      },
      onFailed,
    });
    queue.setIdle(true);
    queue.enqueue("vieja", null);
    queue.enqueue("vieja 2", null);
    await flush();
    queue.drop();
    queue.enqueue("nueva", null);
    turns[0]!.resolve(false);
    await flush();
    expect(onFailed).not.toHaveBeenCalled();
    expect(sent).toEqual(["vieja", "nueva"]);
  });
});
