import { describe, expect, it, vi } from "vitest";

import { createScreenTalk, screenTalkRemote, type TalkBus, type TalkStt } from "./screenTalk";

/** Un bus de eventos de mentira: lo que se emite le llega a quien escucha, como con Tauri. */
function fakeBus(): TalkBus & { sent: Array<[string, unknown]> } {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const sent: Array<[string, unknown]> = [];
  return {
    sent,
    emit: (event, payload) => {
      sent.push([event, payload]);
      listeners.get(event)?.forEach((listener) => listener(payload));
    },
    listen: (event, listener) => {
      const set = listeners.get(event) ?? new Set();
      set.add(listener as (payload: unknown) => void);
      listeners.set(event, set);
      return () => set.delete(listener as (payload: unknown) => void);
    },
  };
}

/** Un Whisper de mentira: lo que "se oye" llega por `onTranscript`, y al cortar entrega lo último. */
function fakeStt() {
  const made: Array<{ hear: (text: string, levelDb?: number) => void; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }> = [];
  const create = (callbacks: { onTranscript: (text: string, meta?: { levelDb: number }) => void }): TalkStt => {
    let tail: string | null = null;
    const stt = {
      start: vi.fn(async () => true),
      stop: vi.fn(async () => {
        if (tail) callbacks.onTranscript(tail);
      }),
      hear: (text: string, levelDb?: number) =>
        callbacks.onTranscript(text, levelDb === undefined ? undefined : { levelDb }),
      leaveForLast: (text: string) => {
        tail = text;
      },
    };
    made.push(stt);
    return stt;
  };
  return { create, made };
}

describe("la pantallita graba lo que se dice con Alt+Z", () => {
  it("al apretar abre su micrófono, al soltar lo corta y devuelve todo lo dicho, lo último incluido", async () => {
    const bus = fakeBus();
    const stt = fakeStt();
    const talk = createScreenTalk({ bus, createStt: stt.create, prepare: async () => {} });

    await talk.start(1);
    stt.made[0]!.hear("probando uno dos tres");
    (stt.made[0] as unknown as { leaveForLast: (t: string) => void }).leaveForLast("el ficus necesita agua");
    await talk.stop(1);

    expect(stt.made[0]!.start).toHaveBeenCalledTimes(1);
    expect(stt.made[0]!.stop).toHaveBeenCalledTimes(1);
    expect(bus.sent).toContainEqual(["daimon-screen-talk-said", { id: 1, text: "probando uno dos tres el ficus necesita agua" }]);
  });

  it("se queda con la voz de quien le habla al micrófono, no con la de la habitación", async () => {
    const bus = fakeBus();
    const stt = fakeStt();
    const talk = createScreenTalk({ bus, createStt: stt.create, prepare: async () => {} });

    await talk.start(2);
    // Los niveles medidos el 17/10: el amigo de fondo, −32 dB; Lucas al micrófono, −17 dB.
    stt.made[0]!.hear("y entonces le dije", -32);
    stt.made[0]!.hear("Daimon, ¿qué hora es en Madrid?", -17);
    stt.made[0]!.hear("no sé, che", -32);
    await talk.stop(2);

    expect(bus.sent).toContainEqual(["daimon-screen-talk-said", { id: 2, text: "Daimon, ¿qué hora es en Madrid?" }]);
  });

  it("soltar algo que no se apretó contesta vacío, para que nadie se quede esperando", async () => {
    const bus = fakeBus();
    const talk = createScreenTalk({ bus, createStt: fakeStt().create, prepare: async () => {} });

    await talk.stop(7);

    expect(bus.sent).toContainEqual(["daimon-screen-talk-said", { id: 7, text: "" }]);
  });
});

// Spec 2026-10-18: Alt+Z prende también la estela; lo dibujado tiene que llegar a la principal
// ANTES que el texto, para que vaya con ese mensaje.
describe("Alt+Z con la estela", () => {
  it("prende la estela al apretar y manda lo dicho recién después de mandar lo dibujado", async () => {
    const bus = fakeBus();
    const order: string[] = [];
    const onPress = {
      start: vi.fn(() => { order.push("estela"); }),
      beforeSaid: vi.fn(async () => { order.push("dibujado"); }),
    };
    const talk = createScreenTalk({ bus, createStt: fakeStt().create, prepare: async () => {}, onPress });

    await talk.start(3);
    expect(onPress.start).toHaveBeenCalledTimes(1);
    const off = bus.listen("daimon-screen-talk-said", () => order.push("dicho"));
    await talk.stop(3);
    off();

    expect(order).toEqual(["estela", "dibujado", "dicho"]);
  });

  // Review Focus 5: sin XWayland la estela no se prende, y hablar tiene que seguir andando.
  it("si la estela no puede prenderse o mandar, la voz se graba y se manda igual", async () => {
    const bus = fakeBus();
    const stt = fakeStt();
    const onPress = {
      start: vi.fn(() => { throw new Error("no hay XWayland"); }),
      beforeSaid: vi.fn(async () => { throw new Error("no hay XWayland"); }),
    };
    const talk = createScreenTalk({ bus, createStt: stt.create, prepare: async () => {}, onPress });

    await talk.start(4);
    stt.made[0]!.hear("fijate esto");
    await talk.stop(4);

    expect(bus.sent).toContainEqual(["daimon-screen-talk-said", { id: 4, text: "fijate esto" }]);
  });
});

// /optimus 18/10/2026: con el micrófono caído, Alt+Z no decía nada y mandaba vacío.
describe("Alt+Z cuando el micrófono no anda", () => {
  it("lo dice: el motivo del reconocedor llega a quien lo muestra", async () => {
    const bus = fakeBus();
    const onError = vi.fn();
    const createStt = (callbacks: { onError?: (message: string) => void }): TalkStt => ({
      start: vi.fn(async () => {
        callbacks.onError?.("No se pudo abrir el micrófono.");
        return false;
      }),
      stop: vi.fn(async () => {}),
    });
    const talk = createScreenTalk({ bus, createStt, prepare: async () => {}, onError });

    await talk.start(5);
    await talk.stop(5);

    expect(onError).toHaveBeenCalledWith("No se pudo abrir el micrófono.");
  });
});

describe("la principal le pide a la pantallita que grabe", () => {
  it("apretar y soltar viajan por el bus, y lo dicho vuelve a quien soltó", async () => {
    const bus = fakeBus();
    const stt = fakeStt();
    const talk = createScreenTalk({ bus, createStt: stt.create, prepare: async () => {} });
    const off = talk.attach();
    const remote = screenTalkRemote(bus);

    remote.start();
    await vi.waitFor(() => expect(stt.made).toHaveLength(1));
    stt.made[0]!.hear("hola daimon");
    const said = await remote.stop();
    off();

    expect(said).toBe("hola daimon");
  });

  it("si la pantallita no contesta, al rato se rinde con vacío", async () => {
    vi.useFakeTimers();
    try {
      const remote = screenTalkRemote(fakeBus(), 5_000);
      remote.start();
      const said = remote.stop();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await said).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });
});
