/**
 * Hablationx en vivo: el contrato del host (`services/host/daimon_host/hablationx/routes.py`) y su
 * cliente. Sirve para que el shell abra una sesión, escuche el SSE, mande texto o audio del
 * micrófono y responda las confirmaciones sin acoplarse a la implementación en Python.
 */

import { failure, readEventStream, type BotsClientOptions, type StreamResponse } from "./bots";

export type HablationxModelSpeed = "default" | "fastest";
export type HablationxActionSpeed = "deliberate" | "balanced" | "fast";
export type HablationxLevel = "confirm_each" | "plan_then_act" | "act_silently";

export interface HablationxSessionOptions {
  goal?: string;
  model_speed?: HablationxModelSpeed;
  action_speed?: HablationxActionSpeed;
  level?: HablationxLevel;
  max_fps?: number;
  max_width?: number;
  jpeg_quality?: number;
  max_turns?: number;
  /** Color de ojos del Daimon de la persona (#rrggbb): los circuitos del cursor. */
  accent?: string;
  /** El modelo elegido en el chat: «local» o «connection:<id>[/<modelo>]». Sin él, la vista configurada. */
  model?: string;
}

export interface HablationxSessionConfig {
  model_speed: HablationxModelSpeed;
  action_speed: HablationxActionSpeed;
  level: HablationxLevel;
  fps: number;
  max_width: number;
  jpeg_quality: number;
  max_turns: number;
  max_actions: number;
}

export interface HablationxEvent {
  kind: string;
  ts?: number;
  text?: string;
  state?: string;
  id?: string;
  name?: string;
  description?: string;
  status?: string;
  summary?: string;
  digest?: string;
  shots?: { index: number; x: number; y: number; w: number; h: number; image_w: number; image_h: number }[];
  [key: string]: unknown;
}

export interface HablationxStatus {
  session_id: string;
  state: string;
  stopped: boolean;
  config: HablationxSessionConfig;
  frame: { index: number; x: number; y: number; w: number; h: number; image_w: number; image_h: number; ts: number } | null;
  metrics: Record<string, unknown>;
}

/**
 * Lee el SSE de Hablationx: cada `data:` es un evento con `kind`. Devuelve los eventos hasta que
 * se cierra la respuesta; el callback se llama apenas llega cada uno.
 */
export async function readHablationxStream(
  res: Pick<StreamResponse, "body">,
  onEvent: (event: HablationxEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  await readEventStream<HablationxEvent>(res, onEvent, { field: "kind", signal });
}

export function createHablationxClient(options: BotsClientOptions) {
  const base = () => (typeof options.baseUrl === "function" ? options.baseUrl() : options.baseUrl);
  const headers = (json = false): Record<string, string> => ({
    ...(json ? { "Content-Type": "application/json" } : {}),
    ...(options.headers?.() ?? {}),
  });
  const send = async <T>(path: string, init: RequestInit, what: string): Promise<T> => {
    const res = await options.fetch(`${base()}${path}`, init);
    if (!res.ok) throw await failure(res, what);
    return (await res.json()) as T;
  };
  const session = (id: string) => `/v1/hablationx/sessions/${encodeURIComponent(id)}`;
  return {
    health: () => send<{ ok: boolean; active_sessions: number }>("/v1/hablationx/health", { headers: headers() }, "Hablationx no responde"),
    create: (body: HablationxSessionOptions = {}) =>
      send<{ session_id: string; config: HablationxSessionConfig }>(
        "/v1/hablationx/sessions",
        { method: "POST", headers: headers(true), body: JSON.stringify(body) },
        "No se pudo abrir Hablationx",
      ),
    status: (id: string) => send<HablationxStatus>(session(id), { headers: headers() }, "No se pudo leer la sesión"),
    metrics: (id: string) => send<Record<string, unknown>>(`${session(id)}/metrics`, { headers: headers() }, "No se pudieron leer las métricas"),
    evidence: (id: string) =>
      send<{ records: Record<string, unknown>[] }>(`${session(id)}/evidence`, { headers: headers() }, "No se pudo leer la evidencia"),
    say: (id: string, text: string, interrupt = true) =>
      send<{ ok: boolean }>(`${session(id)}/say`, { method: "POST", headers: headers(true), body: JSON.stringify({ text, interrupt }) }, "No se pudo mandar el pedido"),
    /** Trozo PCM16 mono en base64 (el shell corta el micrófono en trozos de ~100 ms). */
    audio: (id: string, pcmBase64: string, sampleRate = 16000) =>
      send<{ ok: boolean; listening: boolean }>(
        `${session(id)}/audio`,
        { method: "POST", headers: headers(true), body: JSON.stringify({ pcm_b64: pcmBase64, sample_rate: sampleRate }) },
        "No se pudo mandar el audio",
      ),
    confirm: (id: string, ok: boolean, confirmId?: string) =>
      send<{ ok: boolean; accepted: boolean }>(
        `${session(id)}/confirm`,
        { method: "POST", headers: headers(true), body: JSON.stringify({ ok, id: confirmId ?? null }) },
        "Ya no había nada para confirmar",
      ),
    speed: (id: string, changes: { model_speed?: HablationxModelSpeed; action_speed?: HablationxActionSpeed }) =>
      send<HablationxSessionConfig>(`${session(id)}/speed`, { method: "POST", headers: headers(true), body: JSON.stringify(changes) }, "No se pudo cambiar la velocidad"),
    interrupt: (id: string) => send<{ ok: boolean }>(`${session(id)}/interrupt`, { method: "POST", headers: headers() }, "No se pudo interrumpir"),
    clearOverlay: (id: string) => send<{ ok: boolean }>(`${session(id)}/overlay/clear`, { method: "POST", headers: headers() }, "No se pudo limpiar el overlay"),
    stop: (id: string) => send<{ stopped: boolean }>(`${session(id)}/stop`, { method: "POST", headers: headers() }, "No se pudo detener Hablationx"),
    /** Último JPEG de la pantalla, pedido con las cabeceras del host (devuelve un Blob). */
    frame: async (id: string, bust = 0) => {
      const res = await options.fetch(`${base()}${session(id)}/frame?t=${bust}`, { headers: headers() });
      if (!res.ok) throw await failure(res, "No se pudo leer la pantalla");
      const withBlob = res as unknown as { blob?: () => Promise<Blob> };
      if (typeof withBlob.blob === "function") return withBlob.blob();
      return new Response(res.body as BodyInit | null).blob();
    },
    /** URL directa al JPEG: sirve sólo cuando el host no pide clave (loopback/mismo origen). */
    frameUrl: (id: string, bust = 0) => `${base()}${session(id)}/frame?t=${bust}`,
    /** Abre el SSE y llama `onEvent` por cada evento; termina cuando la sesión se cierra. */
    events: async (id: string, onEvent: (event: HablationxEvent) => void, signal?: AbortSignal) => {
      try {
        const res = await options.fetch(`${base()}${session(id)}/events`, { headers: headers(), signal: signal ?? null });
        if (!res.ok) throw await failure(res, "No se pudo escuchar Hablationx");
        await readHablationxStream(res, onEvent, signal);
      } catch (error) {
        if (signal?.aborted) return;
        throw error;
      }
    },
  };
}

export type HablationxClient = ReturnType<typeof createHablationxClient>;
