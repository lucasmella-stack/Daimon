/**
 * El contrato del correo con el host (`services/host/daimon_host/mail/routes.py`)
 * y el cliente que lo habla. Sólo lo usa el escritorio: conectar se hace desde
 * acá, y el teléfono sólo lee lo conectado.
 *
 * Igual que `bots.ts`: sin React, y quien lo usa le pasa la dirección del host,
 * las cabeceras y su `fetch`.
 */

import { failure, type BotsClientOptions, type StreamResponse } from './bots';

/** Una cuenta de correo guardada. `reconnect`: el proveedor ya no la acepta; hay que volver a conectarla. */
export interface MailAccount {
  email: string;
  status: 'ok' | 'reconnect';
  connected_at: string;
  /** `gmail` (conectada con Google) o `imap` (otra cuenta, con contraseña de aplicación). Un host viejo no lo manda: es Gmail. */
  kind?: 'gmail' | 'imap';
}

export interface MailStatus {
  /** El id del cliente de Google. No es secreto; `null` si todavía no se guardó un cliente. */
  client_id: string | null;
  /** La bóveda no se puede leer (se perdió su clave o el archivo está dañado). */
  locked: boolean;
  accounts: MailAccount[];
}

export interface MailConnectResult {
  /** La dirección de Google para autorizar. Se muestra para copiar si no se pudo abrir. */
  auth_url: string;
  /** Si el host pudo abrir el navegador de la máquina. */
  opened: boolean;
}

/**
 * Un error que se puede mostrar tal cual: el `detail` del host (en castellano) o
 * un texto de respaldo de este cliente. Cualquier otra falla (un `TypeError` del
 * navegador, por ejemplo) no es de este tipo, y la pantalla no la muestra.
 */
export class MailError extends Error {}

/** Lo que se ve cuando el host no contesta (apagado, puerto cerrado, red caída). */
export const MAIL_HOST_UNREACHABLE = "No se pudo hablar con el host de Daimon. Revisá que esté corriendo y probá de nuevo.";

/**
 * El host no tiene las rutas de correo: el módulo de agentes está apagado o es un host viejo,
 * y `/v1/mail/status` responde 404. No es un error de la persona: la pantalla lo muestra
 * en calma y no ofrece el formulario.
 */
export const MAIL_HOST_OUTDATED = "Para usar el correo hay que actualizar y reiniciar el host de Daimon.";

/** El host no tiene el correo (404 en el estado). Se distingue de los otros errores para no mostrarlo en rojo. */
export class MailNotAvailable extends MailError {}

export interface MailClient {
  fetchStatus(): Promise<MailStatus>;
  /** Guarda el cliente de Google. El secreto viaja una vez y nunca vuelve. */
  saveClient(clientId: string, clientSecret: string): Promise<{ client_id: string }>;
  connect(): Promise<MailConnectResult>;
  /** `revoked` false: se borraron los datos locales, pero Google no confirmó la revocación. */
  disconnect(email: string): Promise<{ revoked: boolean }>;
  /** Borra la bóveda entera: el cliente y todas las cuentas. */
  reset(): Promise<void>;
}

export function createMailClient(options: BotsClientOptions): MailClient {
  const base = () => `${typeof options.baseUrl === "function" ? options.baseUrl() : options.baseUrl}/v1/mail`;
  const headers = (json: boolean): Record<string, string> => ({
    ...(json ? { "Content-Type": "application/json" } : {}),
    ...(options.headers?.() ?? {}),
  });

  async function request(path: string, method: string, body?: unknown): Promise<StreamResponse> {
    try {
      return await options.fetch(`${base()}${path}`, {
        method,
        headers: headers(method !== "GET"),
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      // El mensaje del navegador ("Failed to fetch") está en inglés y no dice nada útil: no sale.
      throw new MailError(MAIL_HOST_UNREACHABLE);
    }
  }

  async function call<T>(path: string, fallback: string, method = "GET", body?: unknown): Promise<T> {
    const res = await request(path, method, body);
    if (!res.ok) throw new MailError((await failure(res, fallback)).message);
    return (await res.json()) as T;
  }

  return {
    async fetchStatus() {
      const res = await request("/status", "GET");
      // Un 404 acá es el módulo apagado o un host viejo: no es un "Not Found" para mostrar.
      if (res.status === 404) throw new MailNotAvailable(MAIL_HOST_OUTDATED);
      if (!res.ok) throw new MailError((await failure(res, "No se pudo leer el correo")).message);
      return (await res.json()) as MailStatus;
    },
    saveClient: (clientId, clientSecret) =>
      call("/client", "No se pudo guardar el cliente de Google", "PUT", {
        client_id: clientId,
        client_secret: clientSecret,
      }),
    connect: () => call("/connect", "No se pudo empezar la conexión con Gmail", "POST"),
    disconnect: (email) =>
      call(`/accounts/${encodeURIComponent(email)}`, "No se pudo desconectar la cuenta", "DELETE"),
    async reset() {
      await call("/reset", "No se pudo empezar de nuevo", "POST");
    },
  };
}
