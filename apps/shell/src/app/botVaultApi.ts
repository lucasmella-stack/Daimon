import { fetchJson, jsonHostHeaders } from './http';
import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';

/** La bóveda de un bot: usuarios y claves que su computadora escribe sola, sólo en su sitio. */
const base = (botId: string) => `${LOCAL_HOST_BASE_URL}/v1/bots/${encodeURIComponent(botId)}/vault`;

/** Lo que se ve de una entrada: la clave nunca vuelve del host. */
export interface VaultEntry {
  id: string;
  name: string;
  site: string;
  user: string;
}

export const fetchVault = (botId: string): Promise<{ entries: VaultEntry[] }> =>
  fetchJson<{ entries: VaultEntry[] }>(base(botId), { headers: jsonHostHeaders(), fallbackError: 'No se pudo leer la bóveda.' });

export const addVaultEntry = (
  botId: string,
  entry: { name: string; site: string; user: string; secret: string },
): Promise<VaultEntry> =>
  fetchJson<VaultEntry>(base(botId), {
    method: 'POST',
    headers: jsonHostHeaders(),
    body: JSON.stringify(entry),
    fallbackError: 'No se pudo guardar.',
  });

/** Sin clave (`secret: ''`) sigue la guardada; con otro sitio el host la pide de nuevo. */
export const editVaultEntry = (
  botId: string,
  id: string,
  entry: { name: string; site: string; user: string; secret: string },
): Promise<VaultEntry> =>
  fetchJson<VaultEntry>(`${base(botId)}/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: jsonHostHeaders(),
    body: JSON.stringify(entry),
    fallbackError: 'No se pudo guardar.',
  });

export const deleteVaultEntry = (botId: string, id: string): Promise<{ ok: boolean }> =>
  fetchJson<{ ok: boolean }>(`${base(botId)}/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: jsonHostHeaders(),
    fallbackError: 'No se pudo borrar.',
  });
