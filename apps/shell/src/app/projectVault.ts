import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';
import { fetchJson, jsonHostHeaders } from './http';

/**
 * La bóveda de un proyecto: las claves que su programa recibe como variables en la Terminal. Del host
 * vuelven sólo los nombres; el valor entra y no sale (ver `daimon_host/project_vault.py`).
 */
const url = (workspace: string, name = '') =>
  `${LOCAL_HOST_BASE_URL}/v1/project-vault${name && `/${encodeURIComponent(name)}`}?workspace=${encodeURIComponent(workspace)}`;

export const fetchKeyNames = async (workspace: string): Promise<string[]> =>
  (await fetchJson<{ names: string[] }>(url(workspace), { headers: jsonHostHeaders(), fallbackError: 'No se pudo leer la bóveda.' })).names;

export const saveKey = async (workspace: string, name: string, value: string): Promise<string> =>
  (
    await fetchJson<{ name: string }>(url(workspace), {
      method: 'PUT',
      headers: jsonHostHeaders(),
      body: JSON.stringify({ name, value }),
      fallbackError: 'No se pudo guardar.',
    })
  ).name;

export const deleteKey = (workspace: string, name: string): Promise<{ ok: boolean }> =>
  fetchJson(url(workspace, name), { method: 'DELETE', headers: jsonHostHeaders(), fallbackError: 'No se pudo borrar.' });

/** Cómo pide una clave un agente, sea cual sea su programa (lo dice `agent_runtime/prompts.py`). */
const REQUEST = /\[\[clave:\s*([A-Za-z_][A-Za-z0-9_]{0,99})\s*\]\]/g;

export function askedKeys(text: string): string[] {
  return [...new Set([...text.matchAll(REQUEST)].map((match) => match[1]!))];
}

/** Para leer, copiar y escuchar: el pedido es un nombre, no una marca. */
export const withoutKeyMarks = (text: string): string => text.replace(REQUEST, '`$1`');
