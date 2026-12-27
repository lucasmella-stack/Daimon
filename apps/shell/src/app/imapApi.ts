import { fetchJson, jsonHostHeaders } from './http';
import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';

/**
 * Las cuentas de correo que no son Gmail (IMAP para leer, SMTP para mandar). La contraseña de
 * aplicación viaja al host una sola vez, al conectar: el host entra a los dos servidores y, si
 * anda, la guarda cifrada. Nunca vuelve.
 */
const ENDPOINT = `${LOCAL_HOST_BASE_URL}/v1/mail/imap`;

/** `plain` sólo vale hacia esta misma compu (un puente local); el host rechaza cualquier otro servidor. */
export type ImapSecurity = 'ssl' | 'starttls' | 'plain';

export interface ImapProvider {
  id: string;
  label: string;
  domains: string[];
  /** Dónde se crea la contraseña de aplicación, en palabras. */
  hint: string;
}

export interface ImapAccount {
  email: string;
  status: 'ok' | 'reconnect';
  connected_at: string;
  imap_host?: string;
  smtp_host?: string;
  provider?: string;
}

export interface ImapStatus {
  locked: boolean;
  accounts: ImapAccount[];
  providers: ImapProvider[];
  /** Dominios que no entran por acá, con el motivo. */
  unsupported: Record<string, string>;
  /** El host sabe entrar a Outlook con Microsoft (un host viejo no trae el campo). */
  outlook?: boolean;
}

export interface ImapConnect {
  email: string;
  password: string;
  username?: string;
  imap_host?: string;
  imap_port?: number;
  imap_security?: ImapSecurity;
  smtp_host?: string;
  smtp_port?: number;
  smtp_security?: ImapSecurity;
}

export const fetchImapStatus = (): Promise<ImapStatus> =>
  fetchJson<ImapStatus>(ENDPOINT, { fallbackError: 'No se pudieron leer las cuentas de correo.' });

export const connectImap = (account: ImapConnect): Promise<ImapAccount> =>
  fetchJson<ImapAccount>(`${ENDPOINT}/accounts`, {
    method: 'POST',
    headers: jsonHostHeaders(),
    body: JSON.stringify(account),
    fallbackError: 'No se pudo conectar la cuenta.',
  });

export const disconnectImap = (email: string): Promise<{ ok: true }> =>
  fetchJson(`${ENDPOINT}/accounts/${encodeURIComponent(email)}`, {
    method: 'DELETE',
    fallbackError: 'No se pudo quitar la cuenta.',
  });

/**
 * Outlook y Hotmail no aceptan contraseña: el host abre Microsoft en el navegador y la vuelta guarda la
 * cuenta. Devuelve el enlace (para copiarlo si el navegador no se abrió) y si se abrió.
 */
export const connectOutlook = (): Promise<{ auth_url: string; opened: boolean }> =>
  fetchJson(`${ENDPOINT}/outlook`, { method: 'POST', fallbackError: 'No se pudo abrir el inicio de sesión de Microsoft.' });

/** Borra todas las cuentas guardadas y su clave: la salida cuando no se pueden leer. */
export const resetImap = (): Promise<{ ok: true }> =>
  fetchJson(ENDPOINT, { method: 'DELETE', fallbackError: 'No se pudo empezar de nuevo.' });

/** El proveedor conocido de una dirección, por su dominio. */
export function providerFor(status: ImapStatus | null, email: string): ImapProvider | null {
  const domain = email.trim().toLowerCase().split('@')[1] ?? '';
  return status?.providers.find((p) => p.domains.includes(domain)) ?? null;
}
