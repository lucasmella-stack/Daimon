import { fetchJson, jsonHostHeaders } from './http';
import type { TokenConnectorId } from './connectors';
import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';

/**
 * Los complementos que se conectan con un token. El token vive en el host, cifrado: acá sólo se
 * envía al conectar y nunca vuelve (el estado dice si hay uno guardado, no cuál).
 */
const ENDPOINT = `${LOCAL_HOST_BASE_URL}/v1/connectors`;

export interface TokenConnectorsStatus {
  /** `false` si al host le falta `cryptography`: no puede guardar tokens. */
  available: boolean;
  /** Hay tokens guardados que no se pueden abrir desde esta compu. */
  locked: boolean;
  connectors: Partial<Record<TokenConnectorId, { connected: boolean; connected_at: string | null }>>;
}

export type TokenConnectorTest = { ok: true; identity: string } | { ok: false; error: string };

export const fetchTokenConnectors = (): Promise<TokenConnectorsStatus> =>
  fetchJson<TokenConnectorsStatus>(ENDPOINT, { fallbackError: 'No se pudieron leer las conexiones.' });

/** El host comprueba el token con su servicio antes de guardarlo; si lo rechaza, no se guarda. */
export const connectWithToken = (id: TokenConnectorId, token: string): Promise<{ connected: true; identity: string }> =>
  fetchJson(`${ENDPOINT}/${id}`, {
    method: 'PUT',
    headers: jsonHostHeaders(),
    body: JSON.stringify({ token }),
    fallbackError: 'No se pudo conectar.',
  });

export const testTokenConnector = (id: TokenConnectorId): Promise<TokenConnectorTest> =>
  fetchJson<TokenConnectorTest>(`${ENDPOINT}/${id}/test`, { method: 'POST', fallbackError: 'No se pudo probar la conexión.' });

export const disconnectTokenConnector = (id: TokenConnectorId): Promise<{ connected: false }> =>
  fetchJson(`${ENDPOINT}/${id}`, { method: 'DELETE', fallbackError: 'No se pudo desconectar.' });

/** Borra todos los tokens guardados y su clave: la salida cuando no se pueden abrir. */
export const resetTokenConnectors = (): Promise<{ locked: false }> =>
  fetchJson(ENDPOINT, { method: 'DELETE', fallbackError: 'No se pudo empezar de nuevo.' });
