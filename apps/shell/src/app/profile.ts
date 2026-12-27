/**
 * La ficha: lo que Daimon sabe de la persona.
 *
 * Vive con el resto de los ajustes, en esta máquina. Cada casillero tiene un
 * candado: sin candado acompaña las conversaciones con Daimon; con candado sólo
 * llega a un modelo que corre en esta máquina (lo decide el host), y lo que ese
 * modelo conteste con él queda marcado como privado (no va a la memoria ni a un
 * turno de nube). "Tu semana" no viaja nunca a un modelo. Los bots y la
 * comparación A/B no llevan la ficha: un bot es otro agente, con su propia
 * identidad.
 */
import { SETTINGS_STORAGE_KEY, buildSystemPrompt, readIdentity, type PromptVariant } from './identity';
import { logger } from './logger';

// La ficha (su forma, sus casilleros y la semana) vive en el core: el teléfono la muestra igual.
export { profilePrompt, PROFILE_FIELDS, type ProfileFieldId, type ProfileEntry, WEEK_DAYS, type WeekDayId, type DayHours, type PersonProfile, MAX_PROFILE_ENTRY_CHARS, emptyDay, emptyProfile, normalizeProfile, isQuietTime } from "@daimon/core";

import { emptyProfile, normalizeProfile, profilePrompt, type PersonProfile } from "@daimon/core";

/** La ficha guardada. Fuera de React, como `readIdentity`: la usan los pedidos al modelo. */
export function readProfile(): PersonProfile {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(SETTINGS_STORAGE_KEY) : null;
    return normalizeProfile(raw ? (JSON.parse(raw) as { profile?: unknown }).profile : null);
  } catch {
    // Sin el error: el mensaje de un JSON roto puede citar lo que estaba guardado.
    logger.warn('Ajustes ilegibles: Daimon arranca sin la ficha.');
    return emptyProfile();
  }
}

/**
 * El system prompt de un pedido: la identidad del compañero y lo abierto de la
 * ficha. Lo que tiene candado no pasa por acá: viaja aparte y lo decide el host.
 * El único pedido que arma su propio system es el de mensajes de commit (`commitMessage.ts`), que no lleva la ficha.
 */
export function systemPromptFor(variant: PromptVariant): string {
  return buildSystemPrompt(readIdentity(), variant, profilePrompt(readProfile(), false));
}

/**
 * Lo que tiene candado, como campo del pedido. No va en el system prompt a
 * propósito: el host es el único que sabe si el turno se queda en la máquina, y
 * sólo entonces lo agrega (`private_context`, `chat_pipeline.py`).
 */
export function privateContextField(): { private_context?: string } {
  const text = profilePrompt(readProfile(), true);
  return text ? { private_context: text } : {};
}
