import { fetchJson, jsonHostHeaders } from './http';
import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';

/**
 * El conector de D-Control desde el escritorio. El token vive en el host: acá sólo se envía al
 * guardar y nunca vuelve (el estado dice si hay uno guardado, no cuál).
 */
const ENDPOINT = `${LOCAL_HOST_BASE_URL}/v1/connectors/d-control`;

// La forma vive en el core: el Cerebro del teléfono lee el mismo estado.
export type { DControlStatus } from '@daimon/core';
import type { DControlStatus } from '@daimon/core';

export type DControlTest = { ok: true; role: string; scopes: string[] } | { ok: false; error: string };

export const fetchDControlStatus = (): Promise<DControlStatus> =>
  fetchJson<DControlStatus>(ENDPOINT, { fallbackError: 'No se pudo leer la conexión con D-Control.' });

/** Sin `token` el host conserva el guardado (para cambiar sólo la URL). */
export const saveDControl = (url: string, token: string): Promise<DControlStatus> =>
  fetchJson<DControlStatus>(ENDPOINT, {
    method: 'PUT',
    headers: jsonHostHeaders(),
    body: JSON.stringify(token ? { url, token } : { url }),
    fallbackError: 'No se pudo guardar la conexión con D-Control.',
  });

export const testDControl = (): Promise<DControlTest> =>
  fetchJson<DControlTest>(`${ENDPOINT}/test`, {
    method: 'POST',
    fallbackError: 'No se pudo probar la conexión con D-Control.',
  });
