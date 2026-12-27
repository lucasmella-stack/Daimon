import { describe, expect, it, vi } from "vitest";

import { CUT_LOST, CUT_NO_ANSWER, FOLLOW_MAX_FAILURES, followTurn, NEW_TRACE, traceTurn, wasCut } from "./followTurn";

const user = { id: "u1", role: "user", status: "ok" };
const old = { id: "a0", role: "assistant", status: "ok" };
const answer = { id: "a1", role: "assistant", status: "ok" };
const sleep = async () => {};

const trace = (...events: Array<{ type: string; message?: { id: string } }>) => events.reduce(traceTurn, NEW_TRACE);

describe("un turno al que se le corta la conexión (22/12)", () => {
  it("cortado es: la PC guardó el pedido y no se vio el final", () => {
    expect(wasCut(trace())).toBe(false); // no salió: vuelve a la caja
    expect(wasCut(trace({ type: "user", message: user }, { type: "delta" }))).toBe(true);
    expect(wasCut(trace({ type: "retry", message: user }))).toBe(true);
    expect(wasCut(trace({ type: "user", message: user }, { type: "done", message: answer }))).toBe(false);
    expect(wasCut(trace({ type: "user", message: user }, { type: "error", message: answer }))).toBe(false);
    expect(wasCut(trace({ type: "error" }))).toBe(false);
  });

  it("aguanta sin red, espera a que la PC termine y trae la respuesta de ese pedido, no una de antes", async () => {
    const read = vi
      .fn()
      .mockRejectedValueOnce(new Error("sin red"))
      .mockResolvedValueOnce({ messages: [old, user], busy: true })
      .mockResolvedValue({ messages: [old, user, answer], busy: false });
    const result = await followTurn({ askedId: "u1", read, sleep });
    expect(result?.reply?.id).toBe("a1");
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("una respuesta que falló se muestra, pero no se dice en voz alta", async () => {
    const failed = { ...answer, status: "failed" };
    const result = await followTurn({ askedId: "u1", read: async () => ({ messages: [user, failed], busy: false }), sleep });
    expect(result).toEqual({ messages: [user, failed], reply: null });
  });

  it("si terminó sin guardar respuesta, lo dice", async () => {
    await expect(followTurn({ askedId: "u1", read: async () => ({ messages: [old, user], busy: false }), sleep })).rejects.toThrow(CUT_NO_ANSWER);
  });

  it("no insiste para siempre, ni con la pantalla cerrada", async () => {
    const read = vi.fn().mockRejectedValue(new Error("sin red"));
    await expect(followTurn({ askedId: "u1", read, sleep })).rejects.toThrow(CUT_LOST);
    expect(read).toHaveBeenCalledTimes(FOLLOW_MAX_FAILURES);
    read.mockClear();
    expect(await followTurn({ askedId: "u1", read, sleep, live: () => false })).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
});
