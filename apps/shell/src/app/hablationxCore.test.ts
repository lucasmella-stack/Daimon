import { describe, expect, it } from "vitest";

import {
  createHablationxClient,
  readHablationxStream,
  type HablationxEvent,
} from "../../../../packages/core/src/hablationx";
import type { StreamResponse } from "../../../../packages/core/src/bots";

function streamResponse(parts: string[]): StreamResponse {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part));
      controller.close();
    },
  });
  return {
    ok: true,
    status: 200,
    body,
    json: async () => ({}),
  };
}

describe("Hablationx core client", () => {
  it("lee eventos SSE partidos entre trozos y saltea basura", async () => {
    const events: HablationxEvent[] = [];
    const response = streamResponse([
      'data: {"kind":"frame","digest":"a"}\n',
      'data: {"kind":"turn',
      '","index":1}\n\n',
      "comentario keep-alive\n",
      'data: {"kind":"said","text":"hola"}\n\n',
    ]);
    await readHablationxStream(response, (event) => events.push(event));
    expect(events.map((event) => event.kind)).toEqual(["frame", "turn", "said"]);
    expect(events[2]?.text).toBe("hola");
  });

  it("manda cabeceras del host y pide frame como Blob", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchMock = async (url: string, init?: RequestInit): Promise<StreamResponse> => {
      calls.push({ url, init });
      if (url.endsWith("/frame?t=1")) {
        return new Response(new Uint8Array([0xff, 0xd8]), {
          status: 200,
          headers: { "content-type": "image/jpeg" },
        }) as unknown as StreamResponse;
      }
      if (url.endsWith("/sessions")) {
        return new Response(JSON.stringify({ session_id: "sky_1", config: {} }), { status: 200 }) as unknown as StreamResponse;
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 }) as unknown as StreamResponse;
    };
    const client = createHablationxClient({
      baseUrl: "http://host:8180",
      headers: () => ({ "X-Daimon-Key": "k" }),
      fetch: fetchMock,
    });
    const created = await client.create({ goal: "hola" });
    expect(created.session_id).toBe("sky_1");
    expect((calls[0]?.init?.headers as Record<string, string>)["X-Daimon-Key"]).toBe("k");
    const blob = await client.frame("sky_1", 1);
    expect(blob.size).toBe(2);
    expect(calls[1]?.url).toBe("http://host:8180/v1/hablationx/sessions/sky_1/frame?t=1");
    await client.stop("sky_1");
    expect(calls[2]?.init?.method).toBe("POST");
  });
});
