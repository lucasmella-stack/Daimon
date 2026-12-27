// Los tipos viven en el core: el Stack del teléfono los usa igual.
export type { PhoneSttFallback, PhoneSttState, Sense, SenseRoute, WhisperModel, WhisperState } from "@daimon/core";
import type { PhoneSttFallback, PhoneSttState, Sense, SenseRoute, WhisperState } from "@daimon/core";
import { fetchJson } from "./http";
import { LOCAL_HOST_BASE_URL } from "../voice/endpoints";

const BASE = `${LOCAL_HOST_BASE_URL}/v1/senses/whisper`;

export function getWhisper(): Promise<WhisperState> {
  return fetchJson(BASE, { cache: "no-store" });
}

/**
 * Baja el modelo en el host y, al terminar, lo deja andando: el host hace las
 * dos cosas aunque el panel se cierre. El avance se lee con `getWhisper`.
 */
export function installWhisper(model: string): Promise<WhisperState> {
  return fetchJson(`${BASE}/${encodeURIComponent(model)}/install?activate=true`, { method: "POST" });
}

/** Deja elegido un modelo instalado y reinicia el oído. */
export function activateWhisper(model: string): Promise<WhisperState> {
  return fetchJson(BASE, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model }),
  });
}

const senseUrl = (sense: Sense) => `${LOCAL_HOST_BASE_URL}/v1/senses/${sense}`;

export function getSense(sense: Sense): Promise<SenseRoute> {
  return fetchJson(senseUrl(sense), { cache: "no-store" });
}

export function setSense(sense: Sense, target: string, model: string | null, voice?: string | null): Promise<SenseRoute> {
  const body: Record<string, string> = { target };
  if (model) body.model = model;
  if (voice) body.voice = voice;
  return fetchJson(senseUrl(sense), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}


const PHONE_STT_URL = `${LOCAL_HOST_BASE_URL}/v1/senses/stt/phone`;

/** El oído del teléfono: si sigue a la PC, el motor que usa y qué hace si la PC no contesta. */
export function getPhoneStt(): Promise<PhoneSttState> {
  return fetchJson(PHONE_STT_URL, { cache: "no-store" });
}

/** `pc` (sigue a la PC), `local` (Whisper de la PC) o una conexión y su modelo. */
export function setPhoneStt(target: string, model: string | null): Promise<PhoneSttState> {
  return fetchJson(PHONE_STT_URL, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(model ? { target, model } : { target }),
  });
}

export function setPhoneSttFallback(fallback: PhoneSttFallback): Promise<PhoneSttState> {
  return fetchJson(`${PHONE_STT_URL}/fallback`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fallback }),
  });
}
