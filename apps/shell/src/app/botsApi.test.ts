import { afterEach, describe, expect, it, vi } from "vitest";

import { createBotsClient } from "@daimon/core";

import { readBotStream, sendBotTurn, type BotTurnEvent } from "./botsApi";

function streamOf(...chunks: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
  );
}

async function collect(res: Response): Promise<BotTurnEvent[]> {
  const events: BotTurnEvent[] = [];
  await readBotStream(res, (event) => events.push(event));
  return events;
}

afterEach(() => vi.unstubAllGlobals());

describe("readBotStream", () => {
  it("entrega los eventos en orden", async () => {
    const events = await collect(
      streamOf('data: {"type": "delta", "text": "Ho"}\n\n', 'data: {"type": "delta", "text": "la"}\n\n'),
    );
    expect(events).toEqual([
      { type: "delta", text: "Ho" },
      { type: "delta", text: "la" },
    ]);
  });

  it("arma un evento que llegó partido entre dos trozos de red", async () => {
    const events = await collect(streamOf('data: {"type": "del', 'ta", "text": "Hola"}\n', "\n"));
    expect(events).toEqual([{ type: "delta", text: "Hola" }]);
  });

  it("separa varios eventos que llegaron en un solo trozo", async () => {
    const events = await collect(
      streamOf('data: {"type": "step", "tool": "crear_bot"}\n\ndata: {"type": "delta", "text": "Listo"}\n\n'),
    );
    expect(events.map((event) => event.type)).toEqual(["step", "delta"]);
  });

  it("no parte un carácter de varios bytes que cae entre dos trozos", async () => {
    const bytes = new TextEncoder().encode('data: {"type": "delta", "text": "Verdín"}\n\n');
    const cut = bytes.indexOf(0xc3) + 1; // en medio de la í
    const res = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes.slice(0, cut));
          controller.enqueue(bytes.slice(cut));
          controller.close();
        },
      }),
    );
    expect(await collect(res)).toEqual([{ type: "delta", text: "Verdín" }]);
  });

  it("saltea lo que no es un evento sin cortar el turno", async () => {
    const events = await collect(
      streamOf(": keep-alive\n\n", "data: esto no es json\n\n", 'data: {"sin": "tipo"}\n\n', 'data: {"type": "delta", "text": "ok"}\n\n'),
    );
    expect(events).toEqual([{ type: "delta", text: "ok" }]);
  });

  it("entrega el último evento aunque la transmisión termine sin salto de línea", async () => {
    expect(await collect(streamOf('data: {"type": "delta", "text": "fin"}'))).toEqual([{ type: "delta", text: "fin" }]);
  });
});

describe("sendBotTurn", () => {
  it("manda el texto al hilo y transmite la respuesta", async () => {
    const fetchMock = vi.fn(async () => streamOf('data: {"type": "delta", "text": "Hola"}\n\n'));
    vi.stubGlobal("fetch", fetchMock);
    const events: BotTurnEvent[] = [];

    await sendBotTurn("bot_1", "hola", (event) => events.push(event));

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/v1\/bots\/bot_1\/messages$/);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ text: "hola" });
    expect(events).toEqual([{ type: "delta", text: "Hola" }]);
  });

  it("sin texto reintenta el último turno", async () => {
    const fetchMock = vi.fn(async () => streamOf());
    vi.stubGlobal("fetch", fetchMock);

    await sendBotTurn("bot_1", null, () => undefined);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/v1\/bots\/bot_1\/retry$/);
    expect(init.body).toBeUndefined();
  });

  it("una foto viaja con el texto; sin foto, el cuerpo es el de siempre", async () => {
    const fetchMock = vi.fn(async () => streamOf());
    const client = createBotsClient({ baseUrl: "http://host", fetch: fetchMock as never });

    await client.sendTurn("bot_1", "mirá", () => undefined, { image: "data:image/png;base64,AAAA" });
    await client.sendTurn("bot_1", "hola", () => undefined, {});

    const bodies = (fetchMock.mock.calls as unknown as [string, RequestInit][]).map(([, init]) => JSON.parse(init.body as string));
    expect(bodies).toEqual([{ text: "mirá", image: "data:image/png;base64,AAAA" }, { text: "hola" }]);
  });

  it("lo que no puede empezar se lanza con el motivo del host", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ detail: "este bot todavía está contestando" }), { status: 409 })),
    );

    await expect(sendBotTurn("bot_1", "hola", () => undefined)).rejects.toThrow("este bot todavía está contestando");
  });
});

describe("eliminar un bot", () => {
  it("se lleva su computadora sólo si se pide", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ deleted: "b" })));
    const client = createBotsClient({ baseUrl: () => "http://host", headers: () => ({}), fetch });
    await client.deleteBot("b");
    await client.deleteBot("b", { computer: true });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "http://host/v1/bots/b/forever",
      "http://host/v1/bots/b/forever?computer=true",
    ]);
  });
});
