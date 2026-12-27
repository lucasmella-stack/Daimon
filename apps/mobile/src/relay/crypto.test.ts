import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-crypto", () => ({ getRandomValues: (a: Uint8Array<ArrayBuffer>) => globalThis.crypto.getRandomValues(a) }));

import { FrameReader, MAX_FRAME_BYTES, fromBase64, fromHex, sealRequest, sealRequestWith, toBase64, toHex, type RelayRequest } from "./crypto";

// Los mismos vectores que prueba la PC (services/host-rs/crates/daimon-relay/tests/vectors.json): si el cifrado
// cambia de un lado, fallan los dos.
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

describe("el cifrado del relevo", () => {
  it("sella el pedido igual que Rust", () => {
    const req = JSON.parse(vectors.request_json) as RelayRequest;
    const { sealed } = sealRequestWith(fromHex(vectors.pc_public), req, fromHex(vectors.phone_ephemeral_secret), fromHex(vectors.nonce));
    expect(toHex(sealed)).toBe(vectors.sealed_request);
  });

  it("abre la respuesta que selló Rust, marco por marco", () => {
    const req = JSON.parse(vectors.request_json) as RelayRequest;
    const { opener } = sealRequestWith(fromHex(vectors.pc_public), req, fromHex(vectors.phone_ephemeral_secret), fromHex(vectors.nonce));
    const opened = vectors.sealed_response.map((frame) => toHex(opener.open(fromHex(frame))));
    expect(opened).toEqual(vectors.response_chunks);
  });

  it("un marco cambiado no abre", () => {
    const req = JSON.parse(vectors.request_json) as RelayRequest;
    const { opener } = sealRequestWith(fromHex(vectors.pc_public), req, fromHex(vectors.phone_ephemeral_secret), fromHex(vectors.nonce));
    const frame = fromHex(vectors.sealed_response[0]!);
    frame[frame.length - 1]! ^= 1;
    expect(() => opener.open(frame)).toThrow();
  });

  it("cada pedido lleva otra llave y otro id", () => {
    const pk = fromHex(vectors.pc_public);
    const req = { method: "GET", path: "/v1/bots", headers: {}, body: "", ts: 1, id: "a" };
    expect(toHex(sealRequest(pk, req).sealed)).not.toBe(toHex(sealRequest(pk, req).sealed));
  });

  it("parte el chorro en marcos aunque lleguen cortados", () => {
    const reader = new FrameReader();
    const a = Uint8Array.from([0, 0, 0, 2, 9]);
    const b = Uint8Array.from([9, 0, 0, 0, 1, 7]);
    expect(reader.push(a)).toEqual([]);
    expect(reader.push(b).map(toHex)).toEqual(["000000020909", "0000000107"]);
  });

  it("un marco anunciado más grande que el tope se corta en vez de juntar memoria sin fin", () => {
    const reader = new FrameReader();
    const huge = new Uint8Array(4);
    new DataView(huge.buffer).setUint32(0, MAX_FRAME_BYTES + 1);
    expect(() => reader.push(huge)).toThrow(/marco/);
  });

  it("base64 de ida y vuelta", () => {
    const bytes = Uint8Array.from([0, 1, 2, 250, 251, 252, 253]);
    expect(fromBase64(toBase64(bytes))).toEqual(bytes);
    expect(toBase64(new TextEncoder().encode("hola"))).toBe("aG9sYQ==");
  });
});
