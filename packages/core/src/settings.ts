/**
 * Los Ajustes compartidos por el escritorio y el teléfono:
 * qué claves viven en el host y su cliente. Lo que es de cada aparato (letra, fuente, auriculares, el
 * modelo del chat de esa ventana) no está en la lista y no sale de ahí. Espejo de `SHARED_KEYS` de
 * `services/host/daimon_host/user_settings.py`: cambiar las dos juntas.
 */

import { failure, type BotsClientOptions } from "./bots";

export const SHARED_SETTING_KEYS = [
  "daimonName",
  "daimonPersonality",
  "identityOnboarded",
  "eyeStyle",
  "shellColor",
  "uiHue",
  "editorTheme",
  "profile",
  "cloudVoiceSpeaksPrivate",
  "companionReply",
  "companionHands",
  "companionActLevel",
  "proactiveEnabled",
  "proactiveInterval",
  "proactiveNotificationTtl",
  "proposalTypes",
  "nightStartHour",
  "nightEndHour",
] as const;

export type SharedSettingKey = (typeof SHARED_SETTING_KEYS)[number];

/** Sólo las claves compartidas de unos Ajustes (las que tengan valor). */
export function pickShared(settings: object): Partial<Record<SharedSettingKey, unknown>> {
  const source = settings as Record<string, unknown>;
  const picked: Partial<Record<SharedSettingKey, unknown>> = {};
  for (const key of SHARED_SETTING_KEYS) {
    if (source[key] !== undefined) picked[key] = source[key];
  }
  return picked;
}

/** Las claves cuyo valor cambió entre dos fotos de los Ajustes compartidos. */
export function changedShared(
  before: Partial<Record<SharedSettingKey, unknown>>,
  after: Partial<Record<SharedSettingKey, unknown>>,
): Partial<Record<SharedSettingKey, unknown>> {
  const changes: Partial<Record<SharedSettingKey, unknown>> = {};
  for (const key of SHARED_SETTING_KEYS) {
    if (after[key] !== undefined && JSON.stringify(after[key]) !== JSON.stringify(before[key])) changes[key] = after[key];
  }
  return changes;
}

export interface SharedSettingsDocument {
  settings: Partial<Record<SharedSettingKey, unknown>>;
  updated_at: string | null;
}

/** `GET` y `PATCH /v1/settings`: leer los Ajustes compartidos y cambiar algunas claves. */
export function createSettingsClient(options: BotsClientOptions) {
  const url = () => `${typeof options.baseUrl === "function" ? options.baseUrl() : options.baseUrl}/v1/settings`;
  return {
    async fetch(): Promise<SharedSettingsDocument> {
      const res = await options.fetch(url(), { headers: { ...(options.headers?.() ?? {}) } });
      if (!res.ok) throw await failure(res, "No se pudieron leer los Ajustes");
      return (await res.json()) as SharedSettingsDocument;
    },
    async patch(changes: Partial<Record<SharedSettingKey, unknown>>): Promise<SharedSettingsDocument> {
      const res = await options.fetch(url(), {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(options.headers?.() ?? {}) },
        body: JSON.stringify({ settings: changes }),
      });
      if (!res.ok) throw await failure(res, "No se pudieron guardar los Ajustes");
      return (await res.json()) as SharedSettingsDocument;
    },
  };
}
