import { createBotComputerClient } from "./botComputer";
import {
  askHelp,
  createAgentsClient,
  createBotsClient,
  createChatsClient,
  createCodeClient,
  createConnectClient,
  createKernelClient,
  createModelCatalogClient,
  createMailClient,
  createProjectsClient,
  createSensesClient,
  createSettingsClient,
  createTeamClient,
  fetchConnectionsStatus,
  fetchDControlStatus,
  fetchMismemPass,
  fetchPhoneAccount,
  fetchPhoneUpdate,
  fetchPhoneStatus,
  fetchSystemHealth,
  modelOfPc,
  type BotModelCatalog,
} from "@daimon/core";
import { fetch as expoFetch } from "expo/fetch";

import { savePairing, type Pairing } from "../pairing/pairing";
import { findStandby } from "../pairing/standbyLink";
import { baseUrl, pcFetch } from "../relay/transport";

/**
 * A qué host le habla la app. En desarrollo web queda vacío: la app pide a su
 * mismo origen y Metro lo reenvía al host de esta máquina (`metro.config.js`).
 * En un teléfono es la dirección de la puerta del teléfono, que llega con el
 * emparejamiento (el QR del escritorio, ver `../pairing/pairing.ts`); esta variable
 * queda para forzar un host a mano en desarrollo.
 */
export const HOST_URL = (process.env.EXPO_PUBLIC_DAIMON_HOST ?? "").replace(/\/+$/, "");

/**
 * Si el teléfono (en desarrollo, en la vista web) puede mostrar Enviar en un correo propuesto. Sólo con
 * `DAIMON_APPROVAL_FROM_FILE=1` en Metro (la cabecera la pone Metro, no la app) y con
 * `EXPO_PUBLIC_DAIMON_APPROVAL_DEV=1`. Y sólo con el mismo origen: con un host remoto no se aprueba.
 */
export const APPROVE_FROM_DEV = process.env.EXPO_PUBLIC_DAIMON_APPROVAL_DEV === "1" && HOST_URL === "";

let pairing: Pairing | null = null;
let onUnpaired: (() => void) | null = null;

/** El emparejamiento vigente: a partir de acá todo va a su dirección y con su llave. */
export function setHostPairing(next: Pairing | null, unpaired: (() => void) | null): void {
  pairing = next;
  onUnpaired = unpaired;
}

/** Adónde se le habla ahora: la computadora emparejada, o `HOST_URL`. */
export function hostUrl(): string {
  return pairing ? baseUrl(pairing) : HOST_URL;
}

/** El emparejamiento vigente (para decidir casa o relevo fuera de los clientes). */
export function currentPairing(): Pairing | null {
  return pairing;
}

/** La llave de este teléfono, si está emparejado. Va en cada pedido, también el audio. */
export function hostHeaders(): Record<string, string> {
  return pairing ? { Authorization: `Bearer ${pairing.token}` } : {};
}

// `expo/fetch` y no el `fetch` de React Native: es el que sabe transmitir la
// respuesta por partes, y un turno llega como SSE. Fuera de casa va por el relevo
// (`../relay/transport`), con la respuesta también por partes. Un 401 con llave quiere
// decir que en la computadora quitaron este teléfono: se vuelve a la pantalla de conectar.
const hostFetch = async (url: string, init?: RequestInit): Promise<Response> => {
  const res = pairing
    ? await pcFetch(pairing, url, init)
    : ((await expoFetch(url, init as Parameters<typeof expoFetch>[1])) as unknown as Response);
  if (res.status === 401 && pairing) onUnpaired?.();
  return res;
};

/** Un pedido a la PC por la ruta que haya (casa o relevo), con la llave: para lo que no pasa por un cliente. */
export const hostRequest = (path: string, init?: RequestInit): Promise<Response> =>
  hostFetch(`${hostUrl()}${path}`, { ...init, headers: { ...hostHeaders(), ...(init?.headers as Record<string, string>) } });

let syncing = false;

/** Deja guardado el servidor que tiene la PC para cuando está apagada (o lo saca, si ya no tiene). */
export async function syncStandby(): Promise<void> {
  const before = pairing;
  if (!before || syncing) return;
  syncing = true;
  try {
    const found = await findStandby(before, hostRequest);
    // Mientras se preguntaba pudieron desconectar este teléfono, o emparejarlo con otra PC.
    if (found === undefined || pairing !== before) return;
    pairing = { ...before, standby: found ?? undefined };
    await savePairing(pairing);
  } finally {
    syncing = false;
  }
}

/** El cliente de bots, el mismo contrato que usa el escritorio (`@daimon/core`). */
export const botsClient = createBotsClient({ baseUrl: hostUrl, headers: hostHeaders, fetch: hostFetch });

/**
 * El correo, también de `@daimon/core`. El teléfono sólo lee las cuentas y elige una
 * para el bot: conectar una cuenta se hace desde el escritorio.
 */
export const mailClient = createMailClient({ baseUrl: hostUrl, headers: hostHeaders, fetch: hostFetch });

/** Las charlas con Daimon que guarda el host. */
export const chatsClient = createChatsClient({ baseUrl: hostUrl, headers: hostHeaders, fetch: hostFetch });

/** Las sesiones de Código: se miran y se siguen; aprobar sigue siendo de la PC. */
export const codeClient = createCodeClient({ baseUrl: hostUrl, headers: hostHeaders, fetch: hostFetch });

/** El kernel y sus módulos, para el Cerebro (§7 quater): ver el tablero, prender o apagar y crear. */
export const kernelClient = createKernelClient({ baseUrl: hostUrl, headers: hostHeaders, fetch: hostFetch });

/** Agentes: conexiones, puestos del Equipo, CLIs; elegir la conexión activa y el modo del chat. */
export const agentsClient = createAgentsClient({ baseUrl: hostUrl, headers: hostHeaders, fetch: hostFetch });

/** Conexiones: si D-Control está conectado (conectarlo, en la PC). */
export const fetchDControl = () => fetchDControlStatus({ baseUrl: hostUrl, headers: hostHeaders, fetch: hostFetch });
export const fetchConnections = () => fetchConnectionsStatus({ baseUrl: hostUrl, headers: hostHeaders, fetch: hostFetch });

/** «Conectar»: pide la conexión de un correo, un servicio o un servidor MCP; se termina en la PC. */
export const connectClient = createConnectClient({ baseUrl: hostUrl, headers: hostHeaders, fetch: hostFetch });

/** Un pase de un solo uso para abrir misMEM por la puerta (sólo lectura). */
export const openMismemPass = () => fetchMismemPass({ baseUrl: hostUrl, headers: hostHeaders, fetch: hostFetch });

/** La Ayuda: explica lo que la persona señaló, con el mismo motor que la PC (`/v1/phone/help`). */
export const askPhoneHelp = (system: string, question: string) =>
  askHelp({ baseUrl: hostUrl, headers: hostHeaders, fetch: hostFetch }, system, question);

/** Los Ajustes compartidos con el escritorio. */
export const settingsClient = createSettingsClient({ baseUrl: hostUrl, headers: hostHeaders, fetch: hostFetch });

/** El Stack: el oído (Whisper) y a dónde va cada sentido. */
export const sensesClient = createSensesClient({ baseUrl: hostUrl, headers: hostHeaders, fetch: hostFetch });

/** El Equipo: los modelos de cada conexión, cada puesto (Por defecto / Manual) y el Proactivo. */
export const teamClient = createTeamClient({ baseUrl: hostUrl, headers: hostHeaders, fetch: hostFetch });

/** Los modelos locales de Agentes: el catálogo, bajar o reanudar y pausar (cancelar, en la PC). */
export const modelCatalogClient = createModelCatalogClient({ baseUrl: hostUrl, headers: hostHeaders, fetch: hostFetch });

/** El bloque «Conectado» del Cerebro del panel (`GET /v1/phone/status`). */
export const fetchStatus = () => fetchPhoneStatus({ baseUrl: hostUrl, headers: hostHeaders, fetch: hostFetch });

/** Con qué modelo contesta la PC: el que usa el teléfono mientras no se elija otro acá. */
export const fetchModelOfPc = async (catalog: BotModelCatalog) => modelOfPc((await fetchStatus()).chat_route, catalog);
/** CPU, RAM y GPU de la PC en vivo, para la «Salud del equipo» del Cerebro (`GET /v1/system/health`). */
export const fetchSystemHealthOfPc = (signal?: AbortSignal) =>
  fetchSystemHealth({ baseUrl: hostUrl, headers: hostHeaders, fetch: hostFetch }, signal);
/** Quién usa Daimon en la PC, para el pie del panel. */
export const fetchAccount = () => fetchPhoneAccount({ baseUrl: hostUrl, headers: hostHeaders, fetch: hostFetch });
/** Si hay una versión de la app más nueva que `current`. */
export const fetchUpdate = (current: string) => fetchPhoneUpdate({ baseUrl: hostUrl, headers: hostHeaders, fetch: hostFetch }, current);

/** Los proyectos documentales (el RAG): ver, crear, subir archivos y preguntar (§7 bis). */
export const projectsClient = createProjectsClient({
  baseUrl: hostUrl,
  headers: hostHeaders,
  fetch: hostFetch as unknown as (url: string, init?: RequestInit) => Promise<Response>,
});

/** La computadora de cada bot y su carpeta: ver, encender y apagar, y listar y bajar sus archivos. */
export const botComputerClient = createBotComputerClient({
  baseUrl: hostUrl,
  headers: hostHeaders,
  fetch: hostFetch as unknown as (url: string, init?: RequestInit) => Promise<Response>,
});
