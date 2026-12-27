/**
 * El Equipo como elección del selector de modelo.
 *
 * Además de los modelos concretos, el selector ofrece "Equipo": el Arquitecto
 * escribe la spec y revisa cada micro-tarea, el Peón las hace, cada uno con el
 * modelo de su etiqueta (`services/host/daimon_host/agent_kernel/equipo.py`).
 * Elegirlo hace que las corridas de código pidan `team: true` (lo decide
 * `teamChoiceFor`); elegir un modelo concreto lo suelta. Es una sola elección
 * para toda la app: la del Editor vale también para el modo Work del chat.
 */

import { useCallback, useState } from 'react';

import { LOCAL_TARGET, MODEL_TAG_LABELS, type ModelTag } from './modelTags';
import type { ModelTagAssignments, ModelTagTarget } from './modelTagsApi';
import type { ProviderConnection } from './providerConnectionsApi';
import { loadFromStorage, saveToStorage } from './storage';
import { announceEditorChoice } from './editorChoiceEvent';

export const TEAM_STORAGE_KEY = 'daimon.team';

/** Si está elegido el Equipo. Lo guardado que no es un booleano cuenta como no. */
export function readTeamSelected(): boolean {
  return loadFromStorage<unknown>(TEAM_STORAGE_KEY, false) === true;
}

export function saveTeamSelected(selected: boolean): void {
  saveToStorage(TEAM_STORAGE_KEY, selected);
  announceEditorChoice();
}

/** La elección guardada, con su setter que también la guarda. */
export function useTeamSelection(): [boolean, (selected: boolean) => void] {
  const [selected, setSelected] = useState<boolean>(readTeamSelected);
  const select = useCallback((next: boolean) => {
    setSelected(next);
    saveTeamSelected(next);
  }, []);
  return [selected, select];
}

/** El Equipo tal como lo dibuja el selector. */
export interface TeamOption {
  /** "<modelo del Arquitecto> → <modelo del Peón>" cuando los dos tienen destino. */
  detail: string | null;
  /** Por qué no se puede elegir; null si se puede. */
  reason: string | null;
}

function destination(target: ModelTagTarget, connections: readonly ProviderConnection[]): string {
  if (target.target === LOCAL_TARGET) return 'local';
  const owner = connections.find((connection) => connection.id === target.target);
  return target.model ?? owner?.default_model ?? target.model_ref;
}

/**
 * El Equipo con el modelo de cada puesto, o el motivo por el que no se puede.
 *
 * Nunca se esconde: sin destino para alguno de los dos (o sin respuesta del
 * host) sale deshabilitado con su motivo.
 *
 * @param assignments Lo que devolvió `GET /v1/provider-connections/tags`;
 *   null si todavía no llegó o falló.
 * @param connections Conexiones conocidas, para nombrar el modelo por defecto.
 * @param error Por qué no llegaron las etiquetas, si falló la lectura.
 */
export function teamOption(
  assignments: ModelTagAssignments | null,
  connections: readonly ProviderConnection[] = [],
  error: string | null = null,
): TeamOption {
  if (!assignments) {
    return { detail: null, reason: error ? `No se pudieron leer las etiquetas: ${error}` : 'Leyendo las etiquetas…' };
  }
  const { arquitecto, peon } = assignments;
  if (!arquitecto || !peon) {
    const missing: ModelTag[] = [];
    if (!arquitecto) missing.push('arquitecto');
    if (!peon) missing.push('peon');
    const names = missing.map((tag) => MODEL_TAG_LABELS[tag]).join(' y ');
    return { detail: null, reason: `${names} sin modelo: asignalo en Cerebro → Modelos` };
  }
  return {
    detail: `${destination(arquitecto, connections)} → ${destination(peon, connections)}`,
    reason: null,
  };
}
