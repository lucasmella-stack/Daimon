import { beforeEach, describe, expect, it, vi } from "vitest";

import { AnswerReader, type ReadingState } from "./answerReader";

function setup() {
  const pending = new Map<string, { resolve: (uri: string) => void; reject: (error: Error) => void }>();
  const player = { replace: vi.fn(), play: vi.fn(), pause: vi.fn() };
  let state: ReadingState = { reading: null, failed: null };
  const reader = new AnswerReader(
    player,
    (path) => new Promise((resolve, reject) => pending.set(path, { resolve, reject })),
    (next) => (state = next),
  );
  return { reader, player, pending, state: () => state };
}

describe("leer una respuesta en voz alta (22/12)", () => {
  beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => {}));

  it("suena cuando llega el audio y se apaga al terminar", async () => {
    const { reader, player, pending, state } = setup();
    const done = reader.read("/a");
    expect(state()).toEqual({ reading: "/a", failed: null });
    pending.get("/a")!.resolve("a.wav");
    await done;
    expect(player.replace).toHaveBeenCalledWith("a.wav");
    expect(player.play).toHaveBeenCalledOnce();
    reader.status({ didJustFinish: true, error: null });
    expect(state()).toEqual({ reading: null, failed: null });
  });

  it("cortado antes de que llegue el audio, no suena después", async () => {
    const { reader, player, pending } = setup();
    const done = reader.read("/a");
    reader.stop();
    pending.get("/a")!.resolve("a.wav");
    await done;
    expect(player.play).not.toHaveBeenCalled();
  });

  it("pedida otra, suena sólo la última aunque la primera llegue después", async () => {
    const { reader, player, pending, state } = setup();
    const first = reader.read("/a");
    const second = reader.read("/b");
    pending.get("/b")!.resolve("b.wav");
    pending.get("/a")!.reject(new Error("tarde"));
    await Promise.all([first, second]);
    expect(player.replace.mock.calls).toEqual([["b.wav"]]);
    expect(state()).toEqual({ reading: "/b", failed: null });
  });

  it("si el audio no llega o el reproductor no puede con él, se dice en esa respuesta", async () => {
    const { reader, pending, state } = setup();
    const done = reader.read("/a");
    pending.get("/a")!.reject(new Error("HTTP 502"));
    await done;
    expect(state()).toEqual({ reading: null, failed: "/a" });

    void reader.read("/b");
    reader.status({ didJustFinish: false, error: "404" });
    expect(state()).toEqual({ reading: null, failed: "/b" });
  });
});
