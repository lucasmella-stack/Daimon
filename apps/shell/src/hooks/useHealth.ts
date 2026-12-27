import { useEffect, useState } from "react";

import { fetchJson } from "../app/http.js";
import { probeWhisperServer } from "../voice/whisperProbe.js";
import {
  LOCAL_HOST_BASE_URL,
  LOCAL_LLM_BASE_URL,
  LOCAL_TTS_BASE_URL,
  LOCAL_WHISPER_BASE_URL,
} from "../voice/endpoints.js";
import type { HostLocalModels } from "./useHost.js";

export type HealthStatus = "up" | "down" | "checking";

export interface HealthState {
  llm: HealthStatus;
  /** El modelo local activo (llama-server u Ollama), según el host; `null` si no hay. */
  llmModel: string | null;
  voice: HealthStatus;
  stt: HealthStatus;
  llmUrl: string;
  voiceUrl: string;
  sttUrl: string;
}

const LLM_BASE = LOCAL_LLM_BASE_URL;
const VOICE_BASE = LOCAL_TTS_BASE_URL;
const STT_BASE = LOCAL_WHISPER_BASE_URL;
const POLL_MS = 8000;

async function ping(url: string, signal: AbortSignal): Promise<HealthStatus> {
  try {
    const res = await fetch(url, { method: "GET", signal });
    return res.ok ? "up" : "down";
  } catch {
    return "down";
  }
}

/**
 * El nombre legible del modelo de un `/models` de llama-server. Sin `--alias`,
 * el id es la ruta del GGUF: queda el nombre del archivo sin la extensión.
 */
export function modelNameFromList(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const data = (body as { data?: unknown }).data;
  if (!Array.isArray(data) || data.length === 0) return null;
  const first: unknown = data[0];
  const id = typeof first === "object" && first !== null ? (first as { id?: unknown }).id : undefined;
  if (typeof id !== "string" || !id.trim()) return null;
  // Un id que termina en barra no tiene nombre de archivo: se usa el id entero.
  const file = id.split(/[\\/]/).pop() || id;
  return file.replace(/\.gguf$/i, "");
}

/** Estado del LLM local y, si responde, qué modelo tiene cargado. */
async function pingLlm(url: string, signal: AbortSignal): Promise<{ status: HealthStatus; model: string | null }> {
  let res: Response;
  try {
    res = await fetch(url, { method: "GET", signal });
  } catch {
    return { status: "down", model: null };
  }
  if (!res.ok) return { status: "down", model: null };
  try {
    return { status: "up", model: modelNameFromList(await res.json()) };
  } catch (cause) {
    // Responde pero no con JSON: está vivo, el nombre no se sabe.
    console.warn("llama-server respondió /models sin JSON", cause);
    return { status: "up", model: null };
  }
}

/**
 * El modelo local activo según el host (`/v1/local-models`): sirve igual con
 * llama-server que con Ollama, que no escucha en :8000. Con un host que no expone
 * la ruta se cae al sondeo directo de llama-server de siempre.
 */
async function pingLocalModel(signal: AbortSignal): Promise<{ status: HealthStatus; model: string | null } | null> {
  let listing: HostLocalModels;
  try {
    listing = await fetchJson<HostLocalModels>(`${LOCAL_HOST_BASE_URL}/v1/local-models`, { signal });
  } catch {
    return null;
  }
  const active = listing.models.find((m) => m.active);
  if (!active) return null;
  const up = listing.switch?.state !== "switching" && (active.provider === "ollama" || active.loaded);
  return { status: up ? "up" : "down", model: active.label };
}

/** Estado de Whisper para Ajustes: el mismo sondeo que usa el dictado. */
export async function pingWhisper(baseUrl: string): Promise<HealthStatus> {
  return (await probeWhisperServer(baseUrl)) ? "up" : "down";
}

export function useHealth(): HealthState {
  const [llm, setLlm] = useState<HealthStatus>("checking");
  const [llmModel, setLlmModel] = useState<string | null>(null);
  const [voice, setVoice] = useState<HealthStatus>("checking");
  const [stt, setStt] = useState<HealthStatus>("checking");

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    const run = async () => {
      const [llmProbe, voiceStatus, sttStatus] = await Promise.all([
        pingLocalModel(controller.signal).then((viaHost) => viaHost ?? pingLlm(`${LLM_BASE}/models`, controller.signal)),
        ping(`${VOICE_BASE}/v1/health`, controller.signal),
        pingWhisper(STT_BASE),
      ]);
      if (cancelled) return;
      setLlm(llmProbe.status);
      setLlmModel(llmProbe.model);
      setVoice(voiceStatus);
      setStt(sttStatus);
    };

    void run();
    const id = window.setInterval(() => void run(), POLL_MS);

    return () => {
      cancelled = true;
      controller.abort();
      window.clearInterval(id);
    };
  }, []);

  return { llm, llmModel, voice, stt, llmUrl: LLM_BASE, voiceUrl: VOICE_BASE, sttUrl: STT_BASE };
}
