import { fetchJson, jsonHostHeaders } from './http';
import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';

/** La computadora de un bot: un escritorio en un contenedor que el bot opera y vos ves y tomás. */
const base = (botId: string) => `${LOCAL_HOST_BASE_URL}/v1/bots/${encodeURIComponent(botId)}/computer`;

export type ComputerState = 'sin_docker' | 'sin_crear' | 'creando' | 'arrancando' | 'encendida' | 'apagada' | 'con_problemas';

export interface ComputerStatus {
  exists: boolean;
  state: ComputerState;
  /** Quién la usa: el bot, o la persona cuando tomó el control. */
  control: 'bot' | 'persona';
  /** Lo que el bot pidió que hagas cuando la tomes (`pedir_control`); se borra al tomarla. */
  request: string | null;
  /** Por qué falló la última creación. */
  error: string | null;
  docker: boolean;
  /** El nombre del servidor donde vive, o null si es en esta compu. */
  server: string | null;
  /** Creada con un escritorio anterior: se puede actualizar conservando su carpeta. */
  outdated?: boolean;
}

export const fetchComputer = (botId: string): Promise<ComputerStatus> =>
  fetchJson<ComputerStatus>(base(botId), { fallbackError: 'No se pudo leer la computadora.' });

// Con cuerpo JSON: un formulario de otra página no puede armar este pedido sin preguntar antes.
const accion = (botId: string, path: string, method: 'POST' | 'DELETE', error: string) => (): Promise<ComputerStatus> =>
  fetchJson<ComputerStatus>(`${base(botId)}${path}`, { method, headers: jsonHostHeaders(), body: '{}', fallbackError: error });

/** Sin `serverId`, en esta compu; con él, en ese servidor. */
export const createComputer = (botId: string, serverId?: string | null): Promise<ComputerStatus> =>
  fetchJson<ComputerStatus>(base(botId), {
    method: 'POST',
    headers: jsonHostHeaders(),
    body: JSON.stringify(serverId ? { server: serverId } : {}),
    fallbackError: 'No se pudo crear la computadora.',
  });
export const startComputer = (botId: string) => accion(botId, '/start', 'POST', 'No se pudo encender.')();
export const stopComputer = (botId: string) => accion(botId, '/stop', 'POST', 'No se pudo apagar.')();
/** La rearma con el escritorio de ahora; conserva su carpeta (sesiones incluidas) y sus claves. */
export const updateComputer = (botId: string) => accion(botId, '/update', 'POST', 'No se pudo actualizar.')();
export const deleteComputer = (botId: string) => accion(botId, '', 'DELETE', 'No se pudo borrar.')();

/** La dirección del visor: sólo mirar mientras la tiene el bot; con control cuando la tomás vos. */
export const fetchViewer = (botId: string): Promise<{ url: string; control: 'bot' | 'persona' }> =>
  fetchJson(`${base(botId)}/viewer`, { fallbackError: 'No se pudo abrir el escritorio.' });

export const setControl = (botId: string, person: boolean): Promise<{ control: 'bot' | 'persona' }> =>
  fetchJson(`${base(botId)}/control`, {
    method: 'POST',
    headers: jsonHostHeaders(),
    body: JSON.stringify({ person }),
    fallbackError: 'No se pudo cambiar quién la usa.',
  });

/** Una copia de la carpeta de la computadora (su navegador, sus archivos). */
export interface ComputerSnapshot {
  id: string;
  created_at: string;
  size: number;
}

export const fetchSnapshots = (botId: string): Promise<{ snapshots: ComputerSnapshot[] }> =>
  fetchJson(`${base(botId)}/snapshots`, { fallbackError: 'No se pudieron leer las copias.' });

export const takeSnapshot = (botId: string): Promise<ComputerSnapshot> =>
  fetchJson(`${base(botId)}/snapshots`, { method: 'POST', headers: jsonHostHeaders(), body: '{}', fallbackError: 'No se pudo guardar la copia.' });

export const restoreSnapshot = (botId: string, id: string): Promise<ComputerStatus> =>
  fetchJson(`${base(botId)}/snapshots/${encodeURIComponent(id)}/restore`, {
    method: 'POST',
    headers: jsonHostHeaders(),
    body: '{}',
    fallbackError: 'No se pudo volver a esa copia.',
  });

export const deleteSnapshot = (botId: string, id: string): Promise<{ ok: boolean }> =>
  fetchJson(`${base(botId)}/snapshots/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: jsonHostHeaders(),
    body: '{}',
    fallbackError: 'No se pudo borrar la copia.',
  });

/** Lleva a su navegador tus sesiones de esos sitios (de los ya traídos a Daimon). Cierra su navegador. */
export const sendSessions = (botId: string, domains: string[]): Promise<{ sites: Record<string, number> }> =>
  fetchJson(`${base(botId)}/cookies`, {
    method: 'POST',
    headers: jsonHostHeaders(),
    body: JSON.stringify({ domains }),
    fallbackError: 'No se pudieron llevar las sesiones.',
  });

/** Una entrada de la carpeta del bot (sin lo oculto: su navegador y sus sesiones no se listan). */
export interface ComputerFile {
  name: string;
  type: 'dir' | 'file' | 'link' | 'other';
  size: number;
  /** Segundos desde 1970. */
  modified: number;
}

export const fetchComputerFiles = (botId: string, path: string): Promise<{ path: string; files: ComputerFile[] }> =>
  fetchJson(`${base(botId)}/files?path=${encodeURIComponent(path)}`, { fallbackError: 'No se pudo leer su carpeta.' });

/** Copia un archivo del bot a Descargas/Daimon/<bot> de esta compu; devuelve dónde quedó. */
export const saveComputerFile = (botId: string, path: string): Promise<{ saved: string }> =>
  fetchJson(`${base(botId)}/files/save`, {
    method: 'POST',
    headers: jsonHostHeaders(),
    body: JSON.stringify({ path }),
    fallbackError: 'No se pudo guardar el archivo.',
  });
