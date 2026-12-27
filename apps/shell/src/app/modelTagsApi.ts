import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';
import { fetchJson } from './http';
import type { ModelTag } from './modelTags';

const BASE = `${LOCAL_HOST_BASE_URL}/v1/provider-connections/tags`;

/** Adónde apunta una etiqueta según el host, con el `model_ref` ya resuelto. */
export interface ModelTagTarget {
  /** `local` o el id de la conexión. */
  target: string;
  /** Modelo concreto de esa conexión; null para el local. */
  model: string | null;
  model_ref: string;
}

/** El universo entero: las dos etiquetas, null donde no hay destino. */
export type ModelTagAssignments = Record<ModelTag, ModelTagTarget | null>;

/**
 * Cómo se elige el modelo de un puesto. `default`: lo resuelve el host en el
 * momento (el Arquitecto con la nube en uso, el Peón con el local). `manual`: lo
 * que la persona asignó a mano. Vive en el host, no en el navegador.
 */
export type ModelTagMode = 'default' | 'manual';
export type ModelTagModes = Record<ModelTag, ModelTagMode>;

/** Con qué esfuerzo razona cada puesto (`low`, `high`…); `null` es Default. Vive en el host. */
export type ModelTagEfforts = Record<ModelTag, string | null>;

/** `modes` falta en un host anterior a los modos; `efforts`, en uno anterior al esfuerzo por puesto. */
export interface ModelTagsState {
  tags: ModelTagAssignments;
  modes?: ModelTagModes;
  efforts?: ModelTagEfforts;
}

export function listModelTags(): Promise<ModelTagsState> {
  return fetchJson(BASE, { cache: 'no-store' });
}

export function setModelTagMode(tag: ModelTag, mode: ModelTagMode): Promise<ModelTagsState> {
  return fetchJson(`${BASE}/${tag}/mode`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode }),
  });
}

/** Sin `model`, el host usa el modelo por defecto de la conexión. */
export function assignModelTag(
  tag: ModelTag,
  target: string,
  model?: string,
): Promise<ModelTagsState> {
  return fetchJson(`${BASE}/${tag}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(model ? { target, model } : { target }),
  });
}

export function clearModelTag(tag: ModelTag): Promise<ModelTagsState> {
  return fetchJson(`${BASE}/${tag}`, { method: 'DELETE' });
}

/** El esfuerzo con el que razona un puesto del Equipo; `null` vuelve a Default. */
export function setModelTagEffort(tag: ModelTag, variant: string | null): Promise<ModelTagsState> {
  return fetchJson(`${BASE}/${tag}/effort`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ variant }),
  });
}
