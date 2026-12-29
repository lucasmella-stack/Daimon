import { useEffect, useState } from "react";

import { logger } from "./logger";
import { LOCAL_TARGET } from "./modelTags";
import { listProviderConnections, type ProviderConnection } from "./providerConnectionsApi";
import { API_PROVIDERS, type ProviderInfo } from "./providers/catalog";
import { getSense, getWhisper, type SenseRoute, type WhisperState } from "./sensesApi";
import { whisperMissing } from "./whisperSummary";
import type { HealthStatus } from "../hooks/useHealth";
import { CLOUD_VOICE_PROFILE_ID, voiceEngineOf, type VoiceProfile } from "../voice/index.js";

/** El logo de whisper.cpp: el de OpenAI en monocromo, como su cajita en Cerebro → Modelos. */
export const WHISPER_LOGO: ProviderInfo = { id: "whisper", name: "Whisper", logo: "openai.svg", mono: true };
export const COQUI_LOGO: ProviderInfo = { id: "coqui", name: "Coqui", logo: "coqui.svg", logoOnLight: "coqui-light.svg" };

/** El modelo que usa un servicio de audio: cómo se llama, su logo (si tiene) y el detalle entero. */
export interface SpeechModel {
  label: string;
  title: string;
  logo: ProviderInfo | null;
  /** Falta instalarlo: que no ande no es una falla. */
  missing?: boolean;
}

/** La conexión de nube elegida para un sentido; `null` si va en local o la conexión ya no sirve. */
function cloudOf(route: SenseRoute | null, connections: ProviderConnection[]) {
  if (!route || route.target === LOCAL_TARGET || route.available === false) return null;
  const connection = connections.find((item) => item.id === route.target);
  const info = connection ? API_PROVIDERS.find((provider) => provider.id === connection.provider) : undefined;
  const provider = info?.name ?? connection?.label ?? "nube";
  const model = route.model ?? connection?.default_model ?? provider;
  return { model, provider, info: info ?? null };
}

/** Con qué habla Daimon: el motor del perfil de voz activo, o el modelo de nube si la voz va por ahí. */
export function voiceModelOf(profile: VoiceProfile, route: SenseRoute | null, connections: ProviderConnection[]): SpeechModel {
  const engine = voiceEngineOf(profile);
  if (engine === "cloud" || profile.id === CLOUD_VOICE_PROFILE_ID) {
    const cloud = cloudOf(route, connections);
    if (cloud) return { label: cloud.model, title: `${cloud.provider} · ${cloud.model}`, logo: cloud.info };
    return { label: "nube", title: "Voz de nube sin conexión elegida", logo: null };
  }
  if (engine === "piper") return { label: "Piper", title: `Piper · ${profile.label}`, logo: null };
  if (engine === "xtts") return { label: "XTTS", title: `XTTS · ${profile.label}`, logo: COQUI_LOGO };
  return { label: profile.label, title: profile.label, logo: null };
}

/** Con qué transcribe: el modelo de whisper.cpp que corre, o el de nube si el dictado va por ahí. */
export function transcriptionModelOf(
  whisper: WhisperState | null,
  route: SenseRoute | null,
  connections: ProviderConnection[],
): SpeechModel | null {
  const cloud = cloudOf(route, connections);
  if (cloud) return { label: cloud.model, title: `${cloud.provider} · ${cloud.model}`, logo: cloud.info };
  if (!whisper) return null;
  if (whisperMissing(whisper)) return { label: "sin instalar", title: "whisper.cpp", logo: WHISPER_LOGO, missing: true };
  const id = whisper.running ?? whisper.chosen;
  const label = whisper.models.find((model) => model.id === id)?.label ?? id;
  return { label: `Whisper ${label}`, title: `whisper.cpp · ${label}`, logo: WHISPER_LOGO };
}

/**
 * Los modelos de voz y de transcripción para la barra del Cerebro: se preguntan al montarla y cuando
 * el oído prende o se apaga (recién instalado, la barra seguía diciendo que faltaba).
 * Si el host no contesta, la línea queda sin modelo y el switch sigue diciendo si el servicio anda.
 */
export function useSpeechModels(profile: VoiceProfile | null, hearing: HealthStatus): { voice: SpeechModel | null; transcription: SpeechModel | null } {
  const [whisper, setWhisper] = useState<WhisperState | null>(null);
  const [stt, setStt] = useState<SenseRoute | null>(null);
  const [tts, setTts] = useState<SenseRoute | null>(null);
  const [connections, setConnections] = useState<ProviderConnection[]>([]);

  useEffect(() => {
    let alive = true;
    const ask = <T,>(what: string, read: () => Promise<T>, keep: (value: T) => void) =>
      read().then(
        (value) => alive && keep(value),
        (cause) => logger.warn(`No se pudo leer ${what} para la barra:`, cause),
      );
    void ask("el oído", getWhisper, setWhisper);
    void ask("el motor de transcripción", () => getSense("stt"), setStt);
    void ask("el motor de voz", () => getSense("tts"), setTts);
    void ask("las conexiones", listProviderConnections, (listed) => setConnections(listed.connections));
    return () => {
      alive = false;
    };
  }, [hearing]);

  return {
    voice: profile ? voiceModelOf(profile, tts, connections) : null,
    transcription: transcriptionModelOf(whisper, stt, connections),
  };
}
