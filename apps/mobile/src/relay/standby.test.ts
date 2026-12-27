import { readFileSync } from "node:fs";
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const expoFetch = vi.fn();
vi.mock("expo/fetch", () => ({ fetch: (...args: unknown[]) => expoFetch(...args) }));
vi.mock("expo-crypto", () => ({ getRandomValues: (a: Uint8Array<ArrayBuffer>) => globalThis.crypto.getRandomValues(a) }));
vi.mock("expo-secure-store", () => ({}));
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));

import type { Pairing } from "../pairing/pairing";
import { findStandby } from "../pairing/standbyLink";
import { fromHex, toBase64, type RelayRequest } from "./crypto";
import { standbyAnswering } from "./standby";
import { PC_OFFLINE, forgetRoute, pcFetch } from "./transport";

const vectors = JSON.parse(
  readFileSync(new URL("../../../../services/host-rs/crates/daimon-relay/tests/vectors.json", import.meta.url), "utf8"),
) as { pc_secret: string; pc_public: string };
const SECRET = fromHex(vectors.pc_secret);
const PK = toBase64(fromHex(vectors.pc_public));
const PC = "a".repeat(32);
const SERVER = "b".repeat(32);
const RELAY = "https://relevo.daimon.soy";

const standby = { relay: RELAY, pc: SERVER, pk: PK, token: "llave-del-servidor" };
const pairing: Pairing = { url: "http://192.168.1.135:8190", token: "llave", deviceId: "d", name: "S23", relay: RELAY, pc: PC, pk: PK, standby };

const text = (value: string) => new TextEncoder().encode(value);

/** Un host del otro lado del relevo: abre el pedido y contesta sellado. */
function answer(sealed: Uint8Array, status: number, body: string): { req: RelayRequest; res: Response } {
  const ephemeral = sealed.subarray(0, 32);
  const salt = new Uint8Array([...ephemeral, ...fromHex(vectors.pc_public)]);
  const key = hkdf(sha256, x25519.getSharedSecret(SECRET, ephemeral), salt, text("daimon-relay v1"), 32);
  const req = JSON.parse(new TextDecoder().decode(chacha20poly1305(key, sealed.subarray(32, 44), text("req")).decrypt(sealed.subarray(44))));
  const frames = [text(JSON.stringify({ status, headers: {} })), text(body), new Uint8Array(0)].flatMap((chunk, i) => {
    const nonce = new Uint8Array(12);
    new DataView(nonce.buffer).setBigUint64(4, BigInt(i));
    const sealedChunk = chacha20poly1305(key, nonce, text("res")).encrypt(chunk);
    const size = new Uint8Array(4);
    new DataView(size.buffer).setUint32(0, sealedChunk.length);
    return [...size, ...sealedChunk];
  });
  return { req, res: new Response(new Uint8Array(frames), { status: 200 }) };
}

let up: { home: boolean; pc: boolean; server: boolean };
let serverStatus: number;
let toPc: RelayRequest[];
let toServer: RelayRequest[];

beforeEach(async () => {
  forgetRoute();
  up = { home: false, pc: false, server: true };
  serverStatus = 200;
  toPc = [];
  toServer = [];
  expoFetch.mockReset();
  expoFetch.mockImplementation(async (url: string, init?: { body?: Uint8Array }) => {
    if (url.startsWith(pairing.url)) {
      if (!up.home) throw new TypeError("Network request failed");
      return new Response('{"de":"casa"}');
    }
    const [who, on, seen, status] = url.endsWith(PC) ? (["pc", up.pc, toPc, 200] as const) : (["servidor", up.server, toServer, serverStatus] as const);
    if (!on) return new Response('{"error":"pc_offline"}', { status: 503 });
    const { req, res } = answer(init!.body!, status, JSON.stringify({ de: who }));
    seen.push(req);
    return res;
  });
});

const chat = (init?: RequestInit) => pcFetch(pairing, `${pairing.url}/v1/chats/c1/messages`, init);
const from = async (res: Response) => ((await res.json()) as { de: string }).de;

describe("con la PC apagada", () => {
  it("la charla la contesta el servidor, con su propia llave", async () => {
    const res = await chat({ method: "POST", headers: { Authorization: "Bearer llave" }, body: '{"text":"hola"}' });
    expect(await from(res)).toBe("servidor");
    expect(toServer[0]!.headers.authorization).toBe("Bearer llave-del-servidor");
    expect(atob(toServer[0]!.body)).toBe('{"text":"hola"}');
    expect(standbyAnswering()).toBe(true);
  });

  it("lo que tiene candado no viaja al servidor", async () => {
    await chat({ method: "POST", body: '{"text":"hola","private_context":"Mis deudas"}' });
    expect(atob(toServer[0]!.body)).toBe('{"text":"hola"}');
  });

  it("lo que no son charlas sigue pidiendo la PC", async () => {
    const res = await pcFetch(pairing, `${pairing.url}/v1/bots`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ detail: PC_OFFLINE });
    expect(toServer).toEqual([]);
  });

  it("si tampoco está el servidor, lo dice por la PC", async () => {
    await chat();
    up.server = false;
    const res = await chat();
    expect(standbyAnswering()).toBe(false);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ detail: PC_OFFLINE });
  });

  it("si el servidor ya no conoce al teléfono, no parece que lo echó la PC", async () => {
    serverStatus = 401;
    const stale = { ...pairing, standby: { ...standby, token: "vieja" } };
    expect((await pcFetch(stale, `${pairing.url}/v1/chats`)).status).toBe(503);
    // Con la PC de vuelta, pide otra llave aunque el servidor sea el mismo.
    const qr = JSON.stringify({ daimon: 2, code: "c", relay: RELAY, pc: SERVER, pk: PK });
    const ask = async (_path: string, init?: RequestInit) => new Response(JSON.stringify(init?.method === "POST" ? { qr } : { pc: SERVER }));
    const found = await findStandby(stale, ask, async () => ({ ...pairing, token: "nueva" }));
    expect(found?.token).toBe("nueva");
  });
});

describe("con la PC prendida", () => {
  it("contesta ella y se va el aviso", async () => {
    await chat();
    expect(standbyAnswering()).toBe(true);
    up.pc = true;
    expect(await from(await chat())).toBe("pc");
    expect(toServer).toHaveLength(1);
    expect(standbyAnswering()).toBe(false);
  });

  it("en casa también se va el aviso", async () => {
    await chat();
    forgetRoute();
    up.home = true;
    expect(await from(await chat())).toBe("casa");
    expect(standbyAnswering()).toBe(false);
  });
});

describe("enlazarse con el servidor", () => {
  const qr = JSON.stringify({ daimon: 2, code: "c", relay: RELAY, pc: SERVER, pk: PK });
  const redeem = vi.fn(async () => ({ ...pairing, token: "nueva" }));
  const pc = (id: string | null) =>
    vi.fn(async (_path: string, init?: RequestInit) => new Response(JSON.stringify(init?.method === "POST" ? { qr } : { pc: id })));

  beforeEach(() => redeem.mockClear());

  it("canjea el código que le consigue la PC", async () => {
    const found = await findStandby({ ...pairing, standby: undefined }, pc(SERVER), redeem);
    expect(found).toEqual({ relay: RELAY, pc: SERVER, pk: PK, token: "nueva" });
  });

  it("si ya es el mismo no pide otra llave", async () => {
    const ask = pc(SERVER);
    expect(await findStandby(pairing, ask, redeem)).toBeUndefined();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(redeem).not.toHaveBeenCalled();
  });

  it("si la PC lo soltó, lo suelta", async () => {
    expect(await findStandby(pairing, pc(null), redeem)).toBeNull();
  });

  it("con la PC apagada no toca nada", async () => {
    const ask = vi.fn(async () => new Response("{}", { status: 503 }));
    expect(await findStandby(pairing, ask, redeem)).toBeUndefined();
  });
});
