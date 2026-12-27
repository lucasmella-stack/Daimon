/**
 * Por dónde le habla el teléfono a la PC (etapa 1): directo si la PC está en la
 * misma red, y si no por el relevo, sellado de punta a punta. La persona no elige nada.
 */
import { fetch as expoFetch } from "expo/fetch";

import type { Pairing } from "../pairing/pairing";
import { rejectStandby, servedByStandby, setStandbyAnswering, withoutPrivate } from "./standby";
import { FrameReader, randomBytes, sealRequest, toBase64, toHex, fromBase64, type RelayRequest } from "./crypto";

/** Lo que dura la decisión antes de volver a probar la red de casa. */
export const ROUTE_TTL_MS = 60_000;
/** Cuánto se espera a la PC en casa antes de ir por el relevo. */
export const HOME_PROBE_MS = 1500;
export const PC_OFFLINE = "Tu PC no está conectada: fijate que esté prendida y con Daimon abierto.";
export const RELAY_CUT = "Se cortó la conexión con la PC.";
/**
 * Cuánto se espera a que la PC EMPIECE a contestar (la cabecera). No es el tope del pedido entero: un turno de la
 * charla llega por SSE y puede durar minutos. Sin esto, una PC colgada dejaba la pantalla esperando para siempre.
 */
export const HEAD_TIMEOUT_MS = 45_000;
/** Con un archivo (dictado, adjunto) el tope también cubre la subida, que con datos móviles puede tardar. */
export const UPLOAD_HEAD_TIMEOUT_MS = 5 * 60_000;
export const PC_SLOW = "La PC no contesta. Probá de nuevo en un rato.";
export const PC_UNREACHABLE = "No llego a la PC. Fijate que esté prendida, con Daimon abierto, y que el teléfono tenga conexión.";

type Route = "direct" | "relay";
let cached: { key: string; route: Route; at: number } | null = null;

/** Olvida la decisión: la próxima vez se vuelve a probar la red de casa (al volver a la app, al cambiar de red). */
export function forgetRoute(): void {
  cached = null;
}

/** ¿Se puede ir por el relevo con este emparejamiento? */
export function hasRelay(p: Pairing | null): p is Pairing & { relay: string; pc: string; pk: string } {
  return Boolean(p?.relay && p.pc && p.pk);
}

/** La base de las URLs que arman los clientes: la de casa, o una del relevo si el QR no trajo la de casa. */
export function baseUrl(p: Pairing): string {
  return p.url || `${p.relay}/v1/relay/${p.pc}`;
}

async function probeHome(p: Pairing): Promise<boolean> {
  if (!p.url) return false;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), HOME_PROBE_MS);
  try {
    const res = await expoFetch(`${p.url}/v1/phone/me`, {
      headers: { Authorization: `Bearer ${p.token}` },
      signal: abort.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Casa o relevo, ahora (cacheado un minuto). */
export async function pickRoute(p: Pairing): Promise<Route> {
  if (!hasRelay(p)) return "direct";
  const key = `${p.url}|${p.pc}`;
  if (cached && cached.key === key && Date.now() - cached.at < ROUTE_TTL_MS) return cached.route;
  const route: Route = (await probeHome(p)) ? "direct" : "relay";
  cached = { key, route, at: Date.now() };
  return route;
}

/**
 * Lo que es una página entera de la PC (misMEM, el escritorio de un bot) no viaja por el relevo, que lleva un
 * pedido por vez: afuera se dice en lugar de abrir una pantalla que nunca carga.
 */
export async function requireHome(p: Pairing | null, what: string): Promise<void> {
  if (p && hasRelay(p) && (await pickRoute(p)) === "relay") {
    throw new Error(`${what} se abre cuando el teléfono está en la misma red que la PC.`);
  }
}

/**
 * El `fetch` de los clientes. `url` es la que armaron con `baseUrl`: si la PC no está en casa, se manda por el
 * relevo. Lo que no es de la PC va tal cual.
 */
export async function pcFetch(p: Pairing | null, url: string, init?: RequestInit): Promise<Response> {
  // Una señal propia que también obedece a la del que llama: el tope corta sólo la espera de la cabecera.
  const head = new AbortController();
  const caller = init?.signal as AbortSignal | undefined;
  const follow = () => head.abort(caller?.reason);
  if (caller?.aborted) follow();
  else caller?.addEventListener("abort", follow);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    head.abort();
  }, isUpload(init?.body) ? UPLOAD_HEAD_TIMEOUT_MS : HEAD_TIMEOUT_MS);
  try {
    const res = await routeFetch(p, url, { ...init, signal: head.signal });
    return timedOut ? offline(504, PC_SLOW) : res;
  } catch (error) {
    if (timedOut) return offline(504, PC_SLOW);
    if (!caller?.aborted && isNetworkError(error)) throw new Error(PC_UNREACHABLE, { cause: error });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Lo que tira la red viene en inglés y las pantallas lo muestran tal cual: `expo/fetch` nativo tira
 * «fetch failed: …» (su `FetchError`); la web y el fetch de siempre, un `TypeError`.
 */
function isNetworkError(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof Error && error.message.startsWith("fetch failed"));
}

function isUpload(body: RequestInit["body"]): boolean {
  if (body == null || typeof body === "string") return false;
  return (typeof FormData !== "undefined" && body instanceof FormData) || (typeof Blob !== "undefined" && body instanceof Blob);
}

async function routeFetch(p: Pairing | null, url: string, init?: RequestInit): Promise<Response> {
  const direct = () => expoFetch(url, init as Parameters<typeof expoFetch>[1]) as unknown as Promise<Response>;
  if (!p || !hasRelay(p)) return direct();
  const base = baseUrl(p);
  if (!url.startsWith(base)) return direct();
  const path = url.slice(base.length) || "/";
  if ((await pickRoute(p)) === "direct") {
    try {
      const res = await direct();
      if (servedByStandby(path)) setStandbyAnswering(false);
      return res;
    } catch (error) {
      // La red de casa se fue en el medio (salió del wifi): se prueba por el relevo.
      if ((init?.signal as AbortSignal | undefined)?.aborted) throw error;
      cached = { key: `${p.url}|${p.pc}`, route: "relay", at: Date.now() };
    }
  }
  const res = await relayFetch(p, path, init);
  if (!servedByStandby(path)) return res;
  if (!p.standby || !pcAbsent.has(res)) {
    setStandbyAnswering(false);
    return res;
  }
  // El relevo no le entregó el pedido a nadie: se le puede hacer entero al servidor, sin duplicar nada.
  const { standby } = p;
  const answer = await relayFetch({ ...p, ...standby, url: "" }, path, {
    ...init,
    headers: { ...headerRecord(init?.headers), authorization: `Bearer ${standby.token}` },
    body: withoutPrivate(init?.body),
  });
  // Tampoco está el servidor, o ya no conoce a este teléfono: lo que falta es la PC. Un 401 suyo no desconecta la PC.
  if (answer.status === 401) rejectStandby(standby.token);
  if (pcAbsent.has(answer) || answer.status === 401) {
    setStandbyAnswering(false);
    return res;
  }
  setStandbyAnswering(true);
  return answer;
}

/** Las respuestas que quieren decir «el relevo no tiene conectada a esa PC». */
const pcAbsent = new WeakSet<Response>();

function headerRecord(headers: RequestInit["headers"]): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  const entries: [string, string][] =
    typeof (headers as Headers).forEach === "function" && !Array.isArray(headers)
      ? (() => {
          const list: [string, string][] = [];
          (headers as Headers).forEach((value, name) => list.push([name, value]));
          return list;
        })()
      : Array.isArray(headers)
        ? (headers as [string, string][])
        : Object.entries(headers as Record<string, string>);
  for (const [name, value] of entries) out[name.toLowerCase()] = String(value);
  return out;
}

interface BlobLike {
  arrayBuffer?: () => Promise<ArrayBuffer>;
  bytes?: () => Promise<Uint8Array> | Uint8Array;
  name?: string;
  type?: string;
}

async function blobBytes(value: BlobLike): Promise<Uint8Array> {
  if (typeof value.bytes === "function") return await value.bytes();
  if (typeof value.arrayBuffer === "function") return new Uint8Array(await value.arrayBuffer());
  throw new Error("Este archivo todavía no viaja por el relevo.");
}

/** Un `FormData` como multipart: el relevo lleva bytes, no formularios. */
export async function encodeMultipart(form: FormData): Promise<{ body: Uint8Array; contentType: string }> {
  const boundary = `daimon-${toHex(randomBytes(12))}`;
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const entries = (form as unknown as { entries?: () => Iterable<[string, unknown]> }).entries;
  if (typeof entries !== "function") throw new Error("Este formulario todavía no viaja por el relevo.");
  for (const [name, value] of entries.call(form)) {
    if (typeof value === "string") {
      parts.push(encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
      continue;
    }
    const blob = value as BlobLike;
    const filename = blob.name || "archivo";
    const type = blob.type || "application/octet-stream";
    parts.push(
      encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`,
      ),
      await blobBytes(blob),
      encoder.encode("\r\n"),
    );
  }
  parts.push(encoder.encode(`--${boundary}--\r\n`));
  const body = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    body.set(part, at);
    at += part.length;
  }
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

async function bodyBytes(body: RequestInit["body"], headers: Record<string, string>): Promise<Uint8Array> {
  if (body == null) return new Uint8Array(0);
  if (typeof body === "string") return new TextEncoder().encode(body);
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    const { body: bytes, contentType } = await encodeMultipart(body);
    headers["content-type"] = contentType;
    return bytes;
  }
  return blobBytes(body as unknown as BlobLike);
}

function offline(status: number, detail: string): Response {
  return new Response(JSON.stringify({ detail }), { status, headers: { "content-type": "application/json" } });
}

/** Una respuesta con el cuerpo en vivo: el SSE de la charla llega por partes, como en casa. */
class RelayResponse {
  readonly ok: boolean;
  readonly statusText = "";
  readonly headers: Headers;
  readonly bodyUsed = false;
  constructor(
    readonly status: number,
    headers: Record<string, string>,
    readonly body: ReadableStream<Uint8Array>,
  ) {
    this.ok = status >= 200 && status < 300;
    this.headers = new Headers(headers);
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    const reader = this.body.getReader();
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return out.buffer;
  }

  async text(): Promise<string> {
    return new TextDecoder().decode(await this.arrayBuffer());
  }

  async json(): Promise<unknown> {
    return JSON.parse(await this.text());
  }
}

/** Manda un pedido por el relevo, sellado para la PC, y abre la respuesta a medida que llega. */
export async function relayFetch(p: Pairing, path: string, init?: RequestInit): Promise<Response> {
  if (!hasRelay(p)) throw new Error("Este teléfono no tiene el relevo: volvé a escanear el QR de la PC.");
  const headers = headerRecord(init?.headers);
  const body = await bodyBytes(init?.body, headers);
  const req: RelayRequest = {
    method: (init?.method ?? "GET").toUpperCase(),
    path,
    headers,
    body: toBase64(body),
    ts: Math.floor(Date.now() / 1000),
    id: toHex(randomBytes(16)),
  };
  const { sealed, opener } = sealRequest(fromBase64(p.pk), req);
  let res: Awaited<ReturnType<typeof expoFetch>>;
  try {
    res = await expoFetch(`${p.relay}/v1/relay/${p.pc}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: sealed as unknown as BodyInit,
      signal: init?.signal ?? undefined,
    });
  } catch (error) {
    if ((init?.signal as AbortSignal | undefined)?.aborted) throw error;
    return offline(503, "No hay internet, o el relevo no contesta.");
  }
  if (res.status === 503) {
    const absent = offline(503, PC_OFFLINE);
    pcAbsent.add(absent);
    return absent;
  }
  if (!res.ok || !res.body) return offline(502, `El relevo contestó ${res.status}.`);
  const reader = res.body.getReader();
  const frames = new FrameReader();
  const queue: Uint8Array[] = [];
  /** El próximo trozo abierto: `null` al terminar bien; tira si se cortó. */
  const next = async (): Promise<Uint8Array | null> => {
    while (queue.length === 0) {
      const { done, value } = await reader.read();
      if (done) throw new Error(RELAY_CUT);
      for (const frame of frames.push(value)) queue.push(opener.open(frame));
    }
    const chunk = queue.shift() as Uint8Array;
    return chunk.length === 0 ? null : chunk;
  };
  let head: { status: number; headers: Record<string, string> };
  try {
    const first = await next();
    if (!first) throw new Error(RELAY_CUT);
    head = JSON.parse(new TextDecoder().decode(first));
  } catch {
    return offline(502, RELAY_CUT);
  }
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await next();
        if (chunk) controller.enqueue(chunk);
        else controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
    cancel() {
      void reader.cancel();
    },
  });
  return new RelayResponse(head.status, head.headers, stream) as unknown as Response;
}
