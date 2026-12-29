/**
 * Cerebro → Modelos (antes Stack), lo que comparten el escritorio y el teléfono (
 * quater): el oído (Whisper y sus modelos) y a dónde va cada sentido (visión, transcripción, voz).
 * Desde el teléfono se instala o se elige un modelo de Whisper, se vuelve la visión al modelo local y
 * se elige el oído (el de la PC, el del teléfono y su respaldo); la voz con la que habla la PC, en la PC.
 */

import { failure, type BotsClientOptions } from "./bots";
import { LOCAL_TARGET, type ProviderConnectionSummary } from "./agents";
import { API_PROVIDERS } from "./providers";

export interface WhisperModel {
  id: string;
  label: string;
  size_mb: number;
  installed: boolean;
  /** La descarga de este modelo en esta corrida del host; `null` si nunca se pidió. */
  download: { state: "downloading" | "done" | "error"; percent: number; error: string | null } | null;
}

export interface WhisperState {
  /** El que va a usar el lanzador (`whisper.env`). */
  chosen: string;
  /** El modelo conocido del `whisper-server` vivo; `null` si no corre o corre con otro. */
  running: string | null;
  /** El archivo de modelo del proceso vivo, sea o no de la tabla; `null` = no corre. */
  running_file?: string | null;
  restarting: boolean;
  restart_error: string | null;
  models: WhisperModel[];
}

/**
 * Los sentidos que pueden resolverse en la máquina o en la nube: con qué se ve
 * una imagen, con qué se transcribe el micrófono y con qué habla Daimon.
 */
export type Sense = "vision" | "stt" | "tts";

/** A dónde va un sentido: `local`, o el modelo de una conexión de nube. */
export interface SenseRoute {
  target: string;
  model: string | null;
  /** Sólo la voz: el nombre de voz que pide el proveedor. */
  voice?: string | null;
  /** `false` = la conexión elegida ya no existe o no tiene credencial: el host resuelve en local. */
  available?: boolean;
}

/** El teléfono sigue al oído de la PC hasta que se elige otro. */
export const PHONE_FOLLOWS_PC = "pc";

/** Si la PC no contesta, el dictado del teléfono no dicta o usa el reconocedor de Android (pasa por Google). */
export type PhoneSttFallback = "none" | "android";

/** El oído del teléfono (20/12): si sigue a la PC, el motor que usa de verdad y su respaldo. */
export interface PhoneSttState {
  follows_pc: boolean;
  route: SenseRoute;
  fallback: PhoneSttFallback;
}

/** Cómo suelen llamarse los modelos de cada sentido en los catálogos de los proveedores. */
const AUDIO_HINTS = {
  stt: /whisper|transcri|asr|stt|speech-to-text/i,
  tts: /tts|speech|voice|audio-preview/i,
} as const;

/**
 * Los modelos de un catálogo que sirven para transcribir o para hablar. La API de modelos no dice
 * para qué sirve cada uno, así que se reconoce por el nombre; si ninguno lo parece, el proveedor no
 * ofrece ese sentido (antes se devolvían todos y se ofreció un modelo de chat como voz). Igual, el
 * host prueba el motor antes de aceptarlo.
 */
export function audioModels(models: string[], sense: "stt" | "tts"): string[] {
  return models.filter((model) => AUDIO_HINTS[sense].test(model) && !(sense === "tts" && AUDIO_HINTS.stt.test(model)));
}

/** El respaldo del teléfono en palabras: el de Android dice a dónde va el audio. */
export const PHONE_STT_FALLBACKS: readonly { value: PhoneSttFallback; label: string }[] = [
  { value: "none", label: "No dictar" },
  { value: "android", label: "Android (pasa por Google)" },
];

export interface SttOption {
  value: string;
  label: string;
}

/**
 * Las opciones del oído, iguales en la PC y en el teléfono (20/12): el Whisper de la PC y los modelos
 * que transcriben de las conexiones con clave; el del teléfono además puede seguir a la PC, primero.
 * Un modelo elegido que el catálogo ya no trae se muestra igual.
 */
export function sttOptions(
  connections: ProviderConnectionSummary[],
  models: Record<string, string[]>,
  who: "pc" | "phone",
  chosen?: { value: string; label: string | null },
): SttOption[] {
  const cloud = connections
    .filter((connection) => connection.api_key_configured)
    .flatMap((connection) => {
      const origin = API_PROVIDERS.find((provider) => provider.id === connection.provider)?.name ?? connection.label;
      return audioModels(models[connection.id] ?? [], "stt").map((model) => ({ value: `${connection.id}/${model}`, label: `${model} · ${origin}` }));
    });
  const options = [...(who === "phone" ? [{ value: PHONE_FOLLOWS_PC, label: "Igual que la PC" }] : []), { value: LOCAL_TARGET, label: "Whisper de la PC" }, ...cloud];
  if (chosen?.value && !options.some((option) => option.value === chosen.value)) options.push({ value: chosen.value, label: chosen.label ?? chosen.value });
  return options;
}

/** A dónde va un sentido, como valor de `sttOptions` (se parte con `parseSlotValue`). */
export function senseValue(route: SenseRoute): string {
  return route.target === LOCAL_TARGET ? LOCAL_TARGET : `${route.target}/${route.model ?? ""}`;
}

/** Lo elegido para el teléfono, como valor de `sttOptions`. */
export function phoneSttValue(state: PhoneSttState): string {
  return state.follows_pc ? PHONE_FOLLOWS_PC : senseValue(state.route);
}

/** Ningún modelo bajado ni corriendo: falta instalarlo, que no es una falla. */
export function whisperMissing(state: WhisperState): boolean {
  return !state.running && !state.running_file && !state.models.some((model) => model.installed);
}

/** Lo que se lee debajo de "Oído": qué anda de verdad y qué se está haciendo. */
export function whisperSummary(state: WhisperState | null, failed: boolean): string {
  if (!state) return failed ? "Whisper · el host no informa el modelo" : "Whisper · comprobando";
  const label = (id: string | null) => state.models.find((model) => model.id === id)?.label ?? id;
  const downloading = state.models.find((model) => model.download?.state === "downloading");
  if (downloading) return `Bajando ${downloading.label}… ${downloading.download!.percent} %`;
  if (state.restarting) return `Reiniciando con ${label(state.chosen)}…`;
  const broken = state.models.find((model) => model.download?.state === "error");
  if (broken) return `No se pudo bajar ${broken.label}: ${broken.download!.error}`;
  if (state.restart_error) return `No se pudo reiniciar el oído: ${state.restart_error}`;
  if (state.running) return `Whisper · ${label(state.running)} · andando`;
  if (whisperMissing(state)) return "Whisper · sin instalar";
  // Anda, con un modelo que la tabla no conoce (un override del lanzador): no es "caído".
  return state.running_file ? `Whisper · ${state.running_file} · andando` : "Whisper · caído";
}

/** El tamaño de un modelo de Whisper: «466 MB», «1,5 GB». */
export function whisperSize(mb: number): string {
  return mb >= 1000 ? `${(mb / 1000).toFixed(1).replace(".", ",")} GB` : `${mb} MB`;
}

/** A dónde va un sentido, en palabras: «en esta PC», o el proveedor con su modelo. */
export function senseRouteText(route: SenseRoute | null, connections: ProviderConnectionSummary[]): string {
  if (!route) return "comprobando";
  if (route.target === LOCAL_TARGET) return "en esta PC";
  if (route.available === false) return "la conexión elegida ya no está (resuelve en local)";
  const connection = connections.find((item) => item.id === route.target);
  return [connection?.label ?? "nube", route.model].filter(Boolean).join(" · ");
}

/** Los sentidos por el host, para el teléfono. */
export function createSensesClient(options: BotsClientOptions) {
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
  return {
    whisper: () => send<WhisperState>("/v1/senses/whisper", { headers: headers() }, "No se pudo leer el oído"),
    /** Baja el modelo en el host y, al terminar, lo deja andando (aunque se cierre la pantalla). */
    installWhisper: (model: string) =>
      send<WhisperState>(`/v1/senses/whisper/${encodeURIComponent(model)}/install?activate=true`, { method: "POST", headers: headers() }, "No se pudo instalar el modelo"),
    /** Deja elegido un modelo instalado y reinicia el oído. */
    activateWhisper: (model: string) =>
      send<WhisperState>("/v1/senses/whisper", { method: "PUT", headers: headers(true), body: JSON.stringify({ model }) }, "No se pudo cambiar el modelo"),
    sense: (sense: Sense) => send<SenseRoute>(`/v1/senses/${sense}`, { headers: headers() }, "No se pudo leer el sentido"),
    /** El oído de la PC: `local` (Whisper) o una conexión y su modelo. */
    setStt: (target: string, model: string | null) =>
      send<SenseRoute>("/v1/senses/stt", { method: "PUT", headers: headers(true), body: JSON.stringify(model ? { target, model } : { target }) }, "No se pudo cambiar el oído de la PC"),
    phoneStt: () => send<PhoneSttState>("/v1/senses/stt/phone", { headers: headers() }, "No se pudo leer el oído del teléfono"),
    /** El oído del teléfono: `pc` (sigue a la PC), `local` (Whisper de la PC) o una conexión y su modelo. */
    setPhoneStt: (target: string, model: string | null) =>
      send<PhoneSttState>("/v1/senses/stt/phone", { method: "PUT", headers: headers(true), body: JSON.stringify(model ? { target, model } : { target }) }, "No se pudo cambiar el oído del teléfono"),
    setPhoneSttFallback: (fallback: PhoneSttFallback) =>
      send<PhoneSttState>("/v1/senses/stt/phone/fallback", { method: "PUT", headers: headers(true), body: JSON.stringify({ fallback }) }, "No se pudo cambiar el respaldo"),
    /** Vuelve la visión al modelo local: las imágenes dejan de salir de la PC. */
    visionToLocal: () =>
      send<SenseRoute>("/v1/senses/vision", { method: "PUT", headers: headers(true), body: JSON.stringify({ target: LOCAL_TARGET }) }, "No se pudo volver al modelo local"),
  };
}
