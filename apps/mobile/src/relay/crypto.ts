/**
 * El cifrado del relevo del lado del teléfono (etapa 1). Es el mismo que
 * `services/host-rs/crates/daimon-relay/src/crypto.rs`, y lo prueban los mismos vectores fijos:
 *
 * - llave por pedido: X25519 entre una llave efímera del teléfono y la de la PC, y
 *   HKDF-SHA256(salt = e_pub ‖ pc_pub, info = "daimon-relay v1");
 * - pedido: `e_pub (32) ‖ nonce (12) ‖ ChaCha20-Poly1305(aad = "req")`;
 * - respuesta: marcos `u32 BE largo ‖ ciphertext`, nonce `0000 ‖ contador u64 BE`, aad = "res".
 *
 * El relevo ve a qué PC va y cuánto pesa. Nada más.
 */
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { getRandomValues } from "expo-crypto";

const INFO = new TextEncoder().encode("daimon-relay v1");
const AAD_REQ = new TextEncoder().encode("req");
const AAD_RES = new TextEncoder().encode("res");

/** Lo que la PC le pasa a la puerta del teléfono. `body` va en base64; las cabeceras, ordenadas. */
export interface RelayRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
  /** Segundos unix: la PC rechaza los viejos. */
  ts: number;
  /** 16 bytes al azar en hex: la PC rechaza los repetidos. */
  id: string;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** El JSON igual que el de serde: los campos en el orden del struct y las cabeceras ordenadas (BTreeMap). */
function requestJson(req: RelayRequest): string {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(req.headers).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    headers[name] = value;
  }
  return JSON.stringify({ method: req.method, path: req.path, headers, body: req.body, ts: req.ts, id: req.id });
}

function responseNonce(counter: number): Uint8Array {
  const nonce = new Uint8Array(12);
  new DataView(nonce.buffer).setBigUint64(4, BigInt(counter));
  return nonce;
}

/** Abre, en orden, los marcos de la respuesta de un pedido. */
export class ResponseOpener {
  private counter = 0;
  constructor(private readonly key: Uint8Array) {}

  /** Un marco entero (`u32 BE largo ‖ ciphertext`). Tira si no abre. */
  open(frame: Uint8Array): Uint8Array {
    const len = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(0);
    if (frame.length !== 4 + len) throw new Error("Marco del relevo mal formado.");
    const nonce = responseNonce(this.counter++);
    return chacha20poly1305(this.key, nonce, AAD_RES).decrypt(frame.subarray(4));
  }
}

export function sealRequestWith(
  pcPublic: Uint8Array,
  req: RelayRequest,
  ephemeralSecret: Uint8Array,
  nonce: Uint8Array,
): { sealed: Uint8Array; opener: ResponseOpener } {
  const ePub = x25519.getPublicKey(ephemeralSecret);
  const shared = x25519.getSharedSecret(ephemeralSecret, pcPublic);
  const key = hkdf(sha256, shared, concat(ePub, pcPublic), INFO, 32);
  const sealed = chacha20poly1305(key, nonce, AAD_REQ).encrypt(new TextEncoder().encode(requestJson(req)));
  return { sealed: concat(ePub, nonce, sealed), opener: new ResponseOpener(key) };
}

/** Sella un pedido para la PC con esa llave pública. */
export function sealRequest(pcPublic: Uint8Array, req: RelayRequest): { sealed: Uint8Array; opener: ResponseOpener } {
  return sealRequestWith(pcPublic, req, randomBytes(32), randomBytes(12));
}

export function randomBytes(n: number): Uint8Array {
  return getRandomValues(new Uint8Array(n)) as Uint8Array;
}

/** El marco más grande que se acepta: el relevo corta cuerpos de 25 MB y la PC manda trozos mucho más chicos. */
export const MAX_FRAME_BYTES = 16 * 1024 * 1024;

/** Junta el chorro de la respuesta y lo devuelve en marcos enteros, aunque lleguen partidos. */
export class FrameReader {
  private pending: Uint8Array = new Uint8Array(0);

  push(chunk: Uint8Array): Uint8Array[] {
    this.pending = concat(this.pending, chunk);
    const frames: Uint8Array[] = [];
    while (this.pending.length >= 4) {
      const len = new DataView(this.pending.buffer, this.pending.byteOffset, 4).getUint32(0);
      // Un largo roto (o mentido) haría juntar memoria sin fin esperando un marco que no llega.
      if (len > MAX_FRAME_BYTES) throw new Error(`marco de ${len} bytes: más grande que el tope`);
      if (this.pending.length < 4 + len) break;
      frames.push(this.pending.slice(0, 4 + len));
      this.pending = this.pending.slice(4 + len);
    }
    return frames;
  }
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64.charAt((n >> 18) & 63) + B64.charAt((n >> 12) & 63);
    out += i + 1 < bytes.length ? B64.charAt((n >> 6) & 63) : "=";
    out += i + 2 < bytes.length ? B64.charAt(n & 63) : "=";
  }
  return out;
}

export function fromBase64(text: string): Uint8Array {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let bits = 0;
  let value = 0;
  let at = 0;
  for (const char of clean) {
    value = (value << 6) | B64.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (value >> bits) & 255;
    }
  }
  return out.subarray(0, at);
}
