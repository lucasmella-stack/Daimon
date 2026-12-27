import { fetchJson, jsonHostHeaders } from './http';
import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';

/**
 * Los servidores donde pueden vivir las computadoras de los bots, por SSH. Daimon usa tu ssh y tus
 * llaves; acá sólo viajan nombres, direcciones y huellas.
 */
const ENDPOINT = `${LOCAL_HOST_BASE_URL}/v1/bot-servers`;

export interface BotServer {
  id: string;
  name: string;
  /** `usuario@servidor:puerto` */
  address: string;
}

export interface BotServers {
  /** Si esta compu tiene Docker para crearlas acá. */
  local: boolean;
  servers: BotServer[];
}

export interface Fingerprints {
  address: string;
  /** Ya estaba en tus known_hosts (o en los de Daimon): no hace falta confirmar. */
  known: boolean;
  fingerprints: string[];
}

const post = <T,>(url: string, body: unknown, fallbackError: string) =>
  fetchJson<T>(url, { method: 'POST', headers: jsonHostHeaders(), body: JSON.stringify(body), fallbackError });

export const fetchBotServers = () => fetchJson<BotServers>(ENDPOINT, { fallbackError: 'No se pudieron leer los servidores.' });

export const fetchFingerprints = (address: string) =>
  post<Fingerprints>(`${ENDPOINT}/fingerprint`, { address }, 'No se pudo llegar al servidor.');

export const addBotServer = (name: string, address: string, fingerprints: string[]) =>
  post<BotServer>(ENDPOINT, { name, address, fingerprints }, 'No se pudo agregar el servidor.');

export const fetchServerFingerprints = (id: string) =>
  post<{ fingerprints: string[] }>(`${ENDPOINT}/${encodeURIComponent(id)}/fingerprint`, {}, 'No se pudo llegar al servidor.');

export const trustServer = (id: string, fingerprints: string[]) =>
  post<BotServer>(`${ENDPOINT}/${encodeURIComponent(id)}/trust`, { fingerprints }, 'No se pudo confirmar la huella.');

export const removeBotServer = (id: string) =>
  fetchJson<{ ok: boolean }>(`${ENDPOINT}/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: jsonHostHeaders(),
    body: '{}',
    fallbackError: 'No se pudo quitar el servidor.',
  });
