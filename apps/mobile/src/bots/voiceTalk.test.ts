import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { untilFinished, VoiceTalk, type VoiceStage } from "./voiceTalk";

type Status = { didJustFinish: boolean; error: string | null };

const QUIET_DB = -60;
const VOICE_DB = -20;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** Un teléfono de mentira: la grabadora se queja, como la de Android, si la preparan dos veces. */
function setup() {
  let level = QUIET_DB;
  let mic: "free" | "prepared" | "recording" = "free";
  const listeners = new Set<(status: Status) => void>();
  const stages: VoiceStage[] = [];
  const onError = vi.fn();
  const microphone = {
    allow: vi.fn(async () => true),
    prepare: vi.fn(async () => {
      if (mic !== "free") throw new Error("already prepared");
      mic = "prepared";
    }),
    record: vi.fn(() => void (mic = "recording")),
    level: () => level,
    release: vi.fn(async (): Promise<string | null> => {
      mic = "free";
      return "file:///dicho.m4a";
    }),
  };
  const player = {
    replace: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
    addListener: (_event: string, listener: (status: Status) => void) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
  };
  const transcribe = vi.fn(async () => "hola");
  const send = vi.fn(async (): Promise<{ id: string; content: string } | null> => ({ id: "r1", content: "Hola." }));
  const source = vi.fn(async () => ({ uri: "http://pc/r1" }));
  const talk = new VoiceTalk({
    microphone,
    player: player as never,
    source,
    transcribe,
    send,
    onStage: (stage) => stages.push(stage),
    onError,
  });
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  return {
    talk, microphone, player, transcribe, send, source, onError, listeners, wait,
    mic: () => mic,
    stage: () => stages.at(-1) ?? "off",
    /** Un rato de pieza callada y después una voz, sin el silencio que la cierra. */
    speak: async () => {
      level = QUIET_DB;
      await wait(500);
      level = VOICE_DB;
      await wait(500);
    },
    hush: async () => {
      level = QUIET_DB;
      await wait(1700);
    },
    emit: (status: Partial<Status>) => {
      for (const listener of [...listeners]) listener({ didJustFinish: false, error: null, ...status });
    },
  };
}

describe("la charla por voz", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("escucha, contesta en voz alta y vuelve a escuchar", async () => {
    const phone = setup();
    void phone.talk.toggle();
    await phone.wait(0);
    expect(phone.stage()).toBe("listening");
    await phone.speak();
    await phone.hush();
    expect(phone.send).toHaveBeenCalledWith("hola");
    expect(phone.stage()).toBe("speaking");
    expect(phone.player.play).toHaveBeenCalledOnce();
    phone.emit({ didJustFinish: true });
    await phone.wait(0);
    expect(phone.stage()).toBe("listening");
    expect(phone.mic()).toBe("recording");
  });

  it("cerrarla y que no haya palabras no vuelve a abrir el micrófono (22/12)", async () => {
    const phone = setup();
    phone.transcribe.mockResolvedValue("");
    void phone.talk.toggle();
    await phone.wait(0);
    await phone.speak();
    void phone.talk.toggle();
    await phone.wait(5000);
    expect(phone.stage()).toBe("off");
    expect(phone.mic()).toBe("free");
    expect(phone.microphone.record).toHaveBeenCalledOnce();
    expect(phone.onError).not.toHaveBeenCalled();
  });

  it("sin cerrarla, un ruido sin palabras vuelve a escuchar", async () => {
    const phone = setup();
    phone.transcribe.mockResolvedValueOnce("");
    void phone.talk.toggle();
    await phone.wait(0);
    await phone.speak();
    await phone.hush();
    expect(phone.stage()).toBe("listening");
    expect(phone.microphone.record).toHaveBeenCalledTimes(2);
  });

  it("cerrarla con algo dicho lo manda, y la respuesta queda escrita sin voz", async () => {
    const phone = setup();
    void phone.talk.toggle();
    await phone.wait(0);
    await phone.speak();
    void phone.talk.toggle();
    expect(phone.stage()).toBe("off");
    await phone.wait(5000);
    expect(phone.send).toHaveBeenCalledOnce();
    expect(phone.player.play).not.toHaveBeenCalled();
    expect(phone.mic()).toBe("free");
  });

  it("cortar mientras habla lo calla en el acto y no vuelve a escuchar", async () => {
    const phone = setup();
    void phone.talk.toggle();
    await phone.wait(0);
    await phone.speak();
    await phone.hush();
    void phone.talk.toggle();
    expect(phone.player.pause).toHaveBeenCalledOnce();
    expect(phone.stage()).toBe("off");
    await phone.wait(5000);
    expect(phone.listeners.size).toBe(0);
    expect(phone.microphone.record).toHaveBeenCalledOnce();
  });

  it("cortar mientras baja el audio de la respuesta: no suena al llegar", async () => {
    const phone = setup();
    const audio = deferred<{ uri: string }>();
    phone.source.mockReturnValue(audio.promise);
    void phone.talk.toggle();
    await phone.wait(0);
    await phone.speak();
    await phone.hush();
    expect(phone.stage()).toBe("speaking");
    void phone.talk.toggle();
    audio.resolve({ uri: "http://pc/r1" });
    await phone.wait(5000);
    expect(phone.player.play).not.toHaveBeenCalled();
    expect(phone.stage()).toBe("off");
  });

  it("cortar mientras se prepara el micrófono: no llega a grabar y lo suelta", async () => {
    const phone = setup();
    const ready = deferred<void>();
    phone.microphone.prepare.mockReturnValue(ready.promise);
    void phone.talk.toggle();
    await phone.wait(0);
    void phone.talk.toggle();
    ready.resolve();
    await phone.wait(1000);
    expect(phone.microphone.record).not.toHaveBeenCalled();
    expect(phone.microphone.release).toHaveBeenCalledOnce();
    expect(phone.stage()).toBe("off");
  });

  it("dos toques mientras se pide el permiso abren una sola charla, y se puede cortar", async () => {
    const phone = setup();
    const allowed = deferred<boolean>();
    phone.microphone.allow.mockReturnValue(allowed.promise);
    void phone.talk.toggle();
    void phone.talk.toggle();
    allowed.resolve(true);
    await phone.wait(200);
    expect(phone.stage()).toBe("listening");
    expect(phone.microphone.prepare).toHaveBeenCalledOnce();
    void phone.talk.toggle();
    await phone.wait(1000);
    expect(phone.stage()).toBe("off");
    expect(phone.mic()).toBe("free");
  });

  it("volver a abrirla mientras la anterior suelta el micrófono no la rompe", async () => {
    const phone = setup();
    const freed = deferred<string | null>();
    phone.microphone.release.mockImplementationOnce(async () => {
      const uri = await freed.promise;
      return uri;
    });
    void phone.talk.toggle();
    await phone.wait(300);
    void phone.talk.toggle();
    void phone.talk.toggle();
    await phone.wait(300);
    expect(phone.microphone.prepare).toHaveBeenCalledOnce();
    await phone.microphone.release();
    freed.resolve(null);
    await phone.wait(300);
    expect(phone.microphone.prepare).toHaveBeenCalledTimes(2);
    expect(phone.stage()).toBe("listening");
    expect(phone.onError).not.toHaveBeenCalled();
  });

  it("si nadie habla lo dice y se cierra", async () => {
    const phone = setup();
    void phone.talk.toggle();
    await phone.wait(11_000);
    expect(phone.onError).toHaveBeenCalledWith("No te escuché. Tocá los ojos para volver a hablar.");
    expect(phone.stage()).toBe("off");
    expect(phone.mic()).toBe("free");
  });

  it("sin permiso lo dice y se puede volver a intentar", async () => {
    const phone = setup();
    phone.microphone.allow.mockResolvedValueOnce(false);
    await phone.talk.toggle();
    expect(phone.onError).toHaveBeenCalledWith("Daimon no tiene permiso para usar el micrófono.");
    void phone.talk.toggle();
    await phone.wait(100);
    expect(phone.stage()).toBe("listening");
  });

  it("si no se puede decir la respuesta, avisa y sigue escuchando", async () => {
    const phone = setup();
    void phone.talk.toggle();
    await phone.wait(0);
    await phone.speak();
    await phone.hush();
    phone.emit({ error: "Response code: 502" });
    await phone.wait(0);
    expect(phone.onError).toHaveBeenCalledWith("No pude decir la respuesta en voz alta: Response code: 502");
    expect(phone.stage()).toBe("listening");
  });

  it("salir de la pantalla corta también lo que se estaba mandando", async () => {
    const phone = setup();
    const text = deferred<string>();
    phone.transcribe.mockReturnValue(text.promise);
    void phone.talk.toggle();
    await phone.wait(0);
    await phone.speak();
    void phone.talk.toggle();
    await phone.wait(0);
    phone.talk.dispose();
    text.resolve("hola");
    await phone.wait(100);
    expect(phone.send).not.toHaveBeenCalled();
  });
});

describe("dejar de mirar la charla", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("escuchando: suelta el micrófono y no manda lo que se oyó", async () => {
    const phone = setup();
    void phone.talk.toggle();
    await phone.speak();
    expect(phone.mic()).toBe("recording");
    phone.talk.leave();
    await phone.wait(3000);
    expect(phone.mic()).toBe("free");
    expect(phone.stage()).toBe("off");
    expect(phone.transcribe).not.toHaveBeenCalled();
  });

  it("con el cartel del permiso adelante no se corta: al darlo, escucha", async () => {
    const phone = setup();
    const permission = deferred<boolean>();
    phone.microphone.allow.mockReturnValueOnce(permission.promise);
    void phone.talk.toggle();
    phone.talk.leave();
    permission.resolve(true);
    await phone.wait(300);
    expect(phone.stage()).toBe("listening");
  });
});

describe("dejar de mirar la charla mientras la anterior suelta el micrófono", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("no lo vuelve a abrir detrás", async () => {
    const phone = setup();
    const freed = deferred<string | null>();
    phone.microphone.release.mockImplementationOnce(() => freed.promise);
    void phone.talk.toggle();
    await phone.wait(300);
    void phone.talk.toggle();
    void phone.talk.toggle();
    await phone.wait(300);
    phone.talk.leave();
    freed.resolve(null);
    await phone.wait(300);
    expect(phone.microphone.prepare).toHaveBeenCalledOnce();
    expect(phone.stage()).toBe("off");
  });
});

describe("salir de la pantalla con la voz abierta", () => {
  it("no toca el reproductor ni avisa: Expo ya los soltó", async () => {
    vi.useFakeTimers();
    const phone = setup();
    phone.microphone.release.mockRejectedValue(new Error("released"));
    phone.player.pause.mockImplementation(() => {
      throw new Error("released");
    });
    void phone.talk.toggle();
    await phone.wait(300);
    phone.talk.dispose();
    await phone.wait(300);
    expect(phone.onError).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe("untilFinished", () => {
  it("termina con el error del reproductor y deja de escucharlo", async () => {
    const { player, emit, listeners } = setup();
    const done = untilFinished(player as never, new AbortController().signal);
    emit({});
    emit({ error: "Response code: 502" });
    await expect(done).resolves.toBe("Response code: 502");
    expect(listeners.size).toBe(0);
  });
});
