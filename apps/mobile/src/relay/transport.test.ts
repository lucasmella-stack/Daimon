import { readFileSync } from "node:fs";
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const expoFetch = vi.fn();
vi.mock("expo/fetch", () => ({ fetch: (...args: unknown[]) => expoFetch(...args) }));
vi.mock("expo-crypto", () => ({ getRandomValues: (a: Uint8Array<ArrayBuffer>) => globalThis.crypto.getRandomValues(a) }));

import { fromBase64, fromHex, toBase64, type RelayRequest } from "./crypto";
import { HEAD_TIMEOUT_MS, PC_OFFLINE, UPLOAD_HEAD_TIMEOUT_MS, PC_SLOW, RELAY_CUT, ROUTE_TTL_MS, encodeMultipart, forgetRoute, pcFetch, requireHome, PC_UNREACHABLE } from "./transport";
import type { Pairing } from "../pairing/pairing";

interface Vectors {
  pc_secret: string;
  pc_public: string;
  pc_id: string;
  phone_ephemeral_secret: string;
  nonce: string;
  request_json: string;
  sealed_request: string;
  response_chunks: string[];
  sealed_response: string[];
}

const vectors = JSON.parse(
  readFileSync(new URL("../../../../services/host-rs/crates/daimon-relay/tests/vectors.json", import.meta.url), "utf8"),
) as Vectors;
const PC_SECRET = fromHex(vectors.pc_secret);

const pairing: Pairing = {
  url: "http://192.168.1.135:8190",
  token: "llave",
  deviceId: "d1",
  name: "Pixel",
  relay: "https://relevo.daimon.soy",
  pc: vectors.pc_id,
  pk: toBase64(fromHex(vectors.pc_public)),
};
const RELAY = `https://relevo.daimon.soy/v1/relay/${vectors.pc_id}`;

/** La PC: abre el pedido y sella los trozos de la respuesta (el último, vacío, cierra). */
function pcAnswer(sealed: Uint8Array, chunks: Uint8Array[]): { req: RelayRequest; frames: Uint8Array[] } {
  const ePub = sealed.subarray(0, 32);
  const salt = new Uint8Array([...ePub, ...fromHex(vectors.pc_public)]);
  const key = hkdf(sha256, x25519.getSharedSecret(PC_SECRET, ePub), salt, new TextEncoder().encode("daimon-relay v1"), 32);
  const plain = chacha20poly1305(key, sealed.subarray(32, 44), new TextEncoder().encode("req")).decrypt(sealed.subarray(44));
  const frames = chunks.map((chunk, i) => {
    const nonce = new Uint8Array(12);
    new DataView(nonce.buffer).setBigUint64(4, BigInt(i));
    const ct = chacha20poly1305(key, nonce, new TextEncoder().encode("res")).encrypt(chunk);
    const frame = new Uint8Array(4 + ct.length);
    new DataView(frame.buffer).setUint32(0, ct.length);
    frame.set(ct, 4);
    return frame;
  });
  return { req: JSON.parse(new TextDecoder().decode(plain)) as RelayRequest, frames };
}

const enc = (text: string) => new TextEncoder().encode(text);
const head = (status: number, headers: Record<string, string> = {}) => enc(JSON.stringify({ status, headers }));

/** Lo que contesta el relevo: los marcos en estos trozos de red (cada uno, varios marcos pegados o medio marco). */
function relayBody(parts: Uint8Array[]): Response {
  return new Response(new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p); c.close(); } }), { status: 200 });
}

let seen: RelayRequest[] = [];
let homeUp = true;
let answer: (req: RelayRequest) => Uint8Array[];

beforeEach(() => {
  forgetRoute();
  seen = [];
  homeUp = true;
  answer = () => [head(200, { "content-type": "application/json" }), enc('{"ok":true}'), new Uint8Array(0)];
  expoFetch.mockReset();
  expoFetch.mockImplementation(async (url: string, init?: { body?: Uint8Array }) => {
    if (url.startsWith(pairing.url)) {
      if (!homeUp) throw new TypeError("Network request failed");
      return new Response('{"casa":true}', { status: 200 });
    }
    if (url === RELAY) {
      const { req } = pcAnswer(init!.body!, []);
      seen.push(req);
      const sealed = pcAnswer(init!.body!, answer(req)).frames;
      return relayBody([new Uint8Array(sealed.flatMap((f) => [...f]))]);
    }
    throw new Error(`pedido inesperado ${url}`);
  });
});

afterEach(() => vi.useRealTimers());

describe("el teléfono elige solo", () => {
  it("en casa va directo", async () => {
    const res = await pcFetch(pairing, `${pairing.url}/v1/bots`);
    expect(await res.json()).toEqual({ casa: true });
    expect(seen).toEqual([]);
  });

  it("afuera va por el relevo, con la llave y el cuerpo adentro del sobre", async () => {
    homeUp = false;
    const res = await pcFetch(pairing, `${pairing.url}/v1/chats/a/messages`, {
      method: "POST",
      headers: { Authorization: "Bearer llave", "Content-Type": "application/json" },
      body: '{"text":"hola"}',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(seen[0]!.path).toBe("/v1/chats/a/messages");
    expect(seen[0]!.method).toBe("POST");
    expect(seen[0]!.headers.authorization).toBe("Bearer llave");
    expect(new TextDecoder().decode(fromBase64(seen[0]!.body))).toBe('{"text":"hola"}');
  });

  it("el sse llega por partes", async () => {
    homeUp = false;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    expoFetch.mockImplementationOnce(async () => { throw new TypeError("sin casa"); });
    expoFetch.mockImplementationOnce(async (_url: string, init: { body: Uint8Array }) => {
      const { frames } = pcAnswer(init.body, [head(200), enc("data: uno\n\n"), enc("data: dos\n\n"), new Uint8Array(0)]);
      return new Response(
        new ReadableStream({
          async start(c) {
            c.enqueue(frames[0]!);
            c.enqueue(frames[1]!.subarray(0, 5)); // medio marco
            c.enqueue(frames[1]!.subarray(5));
            await gate; // el resto todavía no llegó
            c.enqueue(new Uint8Array([...frames[2]!, ...frames[3]!]));
            c.close();
          },
        }),
        { status: 200 },
      );
    });
    const res = await pcFetch(pairing, `${pairing.url}/v1/bots/b/turn`, { method: "POST" });
    const reader = res.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: uno\n\n");
    release();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: dos\n\n");
    expect((await reader.read()).done).toBe(true);
  });

  it("si la conexión se corta a mitad, el cuerpo da error", async () => {
    homeUp = false;
    answer = () => [head(200), enc("data: uno\n\n")]; // sin el marco final
    const res = await pcFetch(pairing, `${pairing.url}/v1/bots/b/turn`, { method: "POST" });
    await expect(res.text()).rejects.toThrow(RELAY_CUT);
  });

  it("pc apagada dice que no está conectada", async () => {
    homeUp = false;
    expoFetch.mockImplementation(async (url: string) => {
      if (url.startsWith(pairing.url)) throw new TypeError("sin casa");
      return new Response('{"error":"pc_offline"}', { status: 503 });
    });
    const res = await pcFetch(pairing, `${pairing.url}/v1/bots`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ detail: PC_OFFLINE });
  });

  it("al volver a casa pasa a directo", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    homeUp = false;
    await pcFetch(pairing, `${pairing.url}/v1/bots`);
    expect(seen).toHaveLength(1);
    homeUp = true;
    await pcFetch(pairing, `${pairing.url}/v1/bots`);
    expect(seen).toHaveLength(2); // dentro del minuto sigue por el relevo
    vi.setSystemTime(Date.now() + ROUTE_TTL_MS + 1);
    const res = await pcFetch(pairing, `${pairing.url}/v1/bots`);
    expect(await res.json()).toEqual({ casa: true });
    expect(seen).toHaveLength(2);
  });

  it("si se va del wifi a mitad, el pedido sigue por el relevo", async () => {
    await pcFetch(pairing, `${pairing.url}/v1/bots`); // en casa
    homeUp = false;
    const res = await pcFetch(pairing, `${pairing.url}/v1/bots`);
    expect(await res.json()).toEqual({ ok: true });
    expect(seen).toHaveLength(1);
  });

  it("sin relevo en el QR todo va directo, como antes", async () => {
    homeUp = false;
    const old: Pairing = { url: pairing.url, token: "llave", deviceId: "d1", name: "Pixel" };
    await expect(pcFetch(old, `${pairing.url}/v1/bots`)).rejects.toThrow(PC_UNREACHABLE);
  });

  it("sin red, lo que tira el teléfono se dice en castellano; si lo cortó quien pidió, no", async () => {
    const old: Pairing = { url: pairing.url, token: "llave", deviceId: "d1", name: "Pixel" };
    expoFetch.mockRejectedValue(new Error("fetch failed: Failed to connect to /192.168.1.5:8195"));
    await expect(pcFetch(old, `${pairing.url}/v1/bots`)).rejects.toThrow(PC_UNREACHABLE);
    const abort = new AbortController();
    abort.abort();
    expoFetch.mockRejectedValue(new Error("fetch failed: The operation was aborted."));
    await expect(pcFetch(old, `${pairing.url}/v1/bots`, { signal: abort.signal })).rejects.toThrow("aborted");
  });
});

describe("los formularios viajan como multipart", () => {
  it("un campo y un archivo", async () => {
    const form = new FormData();
    form.append("lang", "es");
    form.append("file", new Blob([enc("audio")], { type: "audio/mp4" }), "dictado.m4a");
    const { body, contentType } = await encodeMultipart(form);
    const text = new TextDecoder().decode(body);
    const boundary = contentType.split("boundary=")[1];
    expect(contentType.startsWith("multipart/form-data; boundary=")).toBe(true);
    expect(text).toContain(`--${boundary}\r\nContent-Disposition: form-data; name="lang"\r\n\r\nes\r\n`);
    expect(text).toContain('name="file"; filename="dictado.m4a"\r\nContent-Type: audio/mp4\r\n\r\naudio\r\n');
    expect(text.endsWith(`--${boundary}--\r\n`)).toBe(true);
  });
});

/** Un fetch que no contesta nunca, salvo que lo aborten: la PC colgada (20/12, «Abriendo la última charla…»). */
function hangs(_url: string, init?: { signal?: AbortSignal }): Promise<Response> {
  return new Promise((_, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });
}

describe("la PC no puede dejar la pantalla colgada", () => {
  const sinRelevo: Pairing = { url: pairing.url, token: "llave", deviceId: "d1", name: "Pixel" };

  it("si en casa no empieza a contestar, da error en vez de esperar para siempre", async () => {
    vi.useFakeTimers();
    expoFetch.mockImplementation(hangs);
    const pending = pcFetch(sinRelevo, `${pairing.url}/v1/chats`);
    await vi.advanceTimersByTimeAsync(HEAD_TIMEOUT_MS);
    const res = await pending;
    expect(res.status).toBe(504);
    expect(await res.json()).toEqual({ detail: PC_SLOW });
  });

  it("por el relevo también", async () => {
    vi.useFakeTimers();
    homeUp = false;
    expoFetch.mockImplementation((url: string, init?: { signal?: AbortSignal }) =>
      url.startsWith(pairing.url) ? Promise.reject(new TypeError("Network request failed")) : hangs(url, init),
    );
    const pending = pcFetch(pairing, `${pairing.url}/v1/chats`);
    await vi.advanceTimersByTimeAsync(HEAD_TIMEOUT_MS + 1);
    const res = await pending;
    expect(res.status).toBe(504);
    expect(await res.json()).toEqual({ detail: PC_SLOW });
  });

  it("un turno largo no se corta: el tope es sólo hasta que la PC empieza a contestar", async () => {
    vi.useFakeTimers();
    let later: ReadableStreamDefaultController<Uint8Array> | null = null;
    expoFetch.mockImplementation(async (_url: string, init?: { signal?: AbortSignal }) => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          later = c;
          c.enqueue(enc("data: hola\n\n"));
          init?.signal?.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
        },
      });
      return new Response(body, { status: 200 });
    });
    const res = await pcFetch(sinRelevo, `${pairing.url}/v1/chats/c1/turn`);
    await vi.advanceTimersByTimeAsync(HEAD_TIMEOUT_MS * 3);
    later!.enqueue(enc("data: chau\n\n"));
    later!.close();
    expect(await res.text()).toBe("data: hola\n\ndata: chau\n\n");
  });

  it("una subida (dictado, adjunto) con datos móviles tiene más tiempo antes de que la PC conteste", async () => {
    vi.useFakeTimers();
    expoFetch.mockImplementation(hangs);
    const form = new FormData();
    form.append("audio", "x");
    let done = false;
    const pending = pcFetch(sinRelevo, `${pairing.url}/v1/bots/stt`, { method: "POST", body: form }).finally(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(HEAD_TIMEOUT_MS * 2);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(UPLOAD_HEAD_TIMEOUT_MS);
    expect((await pending).status).toBe(504);
  });

  it("si la persona cancela, se cancela (no se disfraza de PC lenta)", async () => {
    expoFetch.mockImplementation(hangs);
    const abort = new AbortController();
    const pending = pcFetch(sinRelevo, `${pairing.url}/v1/chats`, { signal: abort.signal });
    abort.abort();
    await expect(pending).rejects.toThrow();
  });
});

describe("las páginas enteras de la PC (22/12)", () => {
  beforeEach(() => {
    expoFetch.mockReset();
    forgetRoute();
  });

  it("en casa se abren; afuera se dice por qué no, en vez de una pantalla que nunca carga", async () => {
    expoFetch.mockResolvedValueOnce({ ok: true });
    await expect(requireHome(pairing, "El escritorio")).resolves.toBeUndefined();
    forgetRoute();
    expoFetch.mockRejectedValueOnce(new Error("sin ruta"));
    await expect(requireHome(pairing, "El escritorio")).rejects.toThrow("El escritorio se abre cuando el teléfono está en la misma red");
  });

  it("sin relevo no hay nada que elegir: se intenta como siempre", async () => {
    await requireHome(null, "misMEM");
    await requireHome({ ...pairing, relay: undefined }, "misMEM");
    expect(expoFetch).not.toHaveBeenCalled();
  });
});
