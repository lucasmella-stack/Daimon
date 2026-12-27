import { fetchJson, jsonHostHeaders } from './http';
import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';

/**
 * Las conexiones a servidores MCP remotos. El inicio de sesión lo hace el host con el SDK oficial:
 * acá sólo se pide «conectar», se muestra la dirección para autorizar y se relee el estado. Los
 * tokens nunca llegan a la pantalla.
 */
const ENDPOINT = `${LOCAL_HOST_BASE_URL}/v1/mcp`;

export interface McpTool {
  name: string;
  description: string;
  /** El servidor la declara de sólo lectura. Un host anterior al 12/12/2026 no lo manda. */
  reads?: boolean;
  /** La persona la dejó correr sin preguntar (su switch en Conexiones). */
  trusted?: boolean;
}

export interface McpServer {
  id: string;
  label: string;
  url: string;
  what: string;
  /** Agregado por dirección (no es del catálogo). */
  custom: boolean;
  connected: boolean;
  /** Hay un inicio de sesión en curso, esperando que la persona autorice. */
  waiting: boolean;
  /** Mientras espera, el código que hay que escribir en el servicio (GitHub). Un host anterior al 12/12/2026 no lo manda. */
  user_code?: string | null;
  tools: McpTool[];
  error: string | null;
  /** Lo que los bots pueden hacer con esta conexión. Un host anterior al 29/11/2026 no lo manda. */
  permission?: McpPermission;
  /** Google: el nombre de la cuenta conectada (su canal o su correo). Host del 13/12/2026 en adelante. */
  account?: string | null;
  /** Google: se le puede sumar otra cuenta del mismo servicio. */
  accounts?: boolean;
  /** Otra cuenta de este servicio del catálogo (`youtube--a1b2c3` → `youtube`). */
  account_of?: string;
  /** «Leer y escribir» con un acceso que sólo lee: hay que tocar Actualizar. */
  needs_reconnect?: boolean;
}

export type McpPermission = 'lectura' | 'escritura';

export interface McpStatus {
  locked: boolean;
  servers: McpServer[];
}

export type McpConnect =
  | { status: 'connected'; tools: McpTool[] }
  | { status: 'waiting'; auth_url: string; opened: boolean; user_code?: string };

export const fetchMcpStatus = (): Promise<McpStatus> =>
  fetchJson<McpStatus>(`${ENDPOINT}/servers`, { fallbackError: 'No se pudieron leer las conexiones MCP.' });

export const connectMcp = (id: string): Promise<McpConnect> =>
  fetchJson<McpConnect>(`${ENDPOINT}/servers/${encodeURIComponent(id)}/connect`, {
    method: 'POST',
    fallbackError: 'No se pudo conectar.',
  });

export const addMcpServer = (url: string, label: string): Promise<{ id: string }> =>
  fetchJson(`${ENDPOINT}/servers`, {
    method: 'POST',
    headers: jsonHostHeaders(),
    body: JSON.stringify({ url, label }),
    fallbackError: 'No se pudo agregar el servidor.',
  });

/** Otra cuenta de Google en el mismo servicio: una conexión nueva, sin conectar. */
export const addMcpAccount = (id: string): Promise<{ id: string }> =>
  fetchJson(`${ENDPOINT}/servers/${encodeURIComponent(id)}/accounts`, {
    method: 'POST',
    fallbackError: 'No se pudo sumar otra cuenta.',
  });

export const setMcpPermission = (id: string, permission: McpPermission): Promise<{ permission: McpPermission }> =>
  fetchJson(`${ENDPOINT}/servers/${encodeURIComponent(id)}/permission`, {
    method: 'PUT',
    headers: jsonHostHeaders(),
    body: JSON.stringify({ permission }),
    fallbackError: 'No se pudo cambiar el permiso.',
  });

/** Prende o apaga una lectura en la lista de las que corren sin preguntar. Devuelve la lista. */
export const setMcpToolTrusted = (id: string, tool: string, trusted: boolean): Promise<{ trusted: string[] }> =>
  fetchJson(`${ENDPOINT}/servers/${encodeURIComponent(id)}/trusted`, {
    method: 'PUT',
    headers: jsonHostHeaders(),
    body: JSON.stringify({ tool, trusted }),
    fallbackError: 'No se pudo cambiar la herramienta.',
  });

export const disconnectMcp = (id: string): Promise<{ ok: true }> =>
  fetchJson(`${ENDPOINT}/servers/${encodeURIComponent(id)}`, { method: 'DELETE', fallbackError: 'No se pudo desconectar.' });

/** Lo que llega de un host viejo (sin estas rutas) no cuenta. */
export function isMcpStatus(value: unknown): value is McpStatus {
  return typeof value === 'object' && value !== null && Array.isArray((value as McpStatus).servers);
}
