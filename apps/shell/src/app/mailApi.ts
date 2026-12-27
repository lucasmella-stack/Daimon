import {
  createMailClient,
  MAIL_HOST_OUTDATED,
  MailError,
  MailNotAvailable,
  type MailAccount,
  type MailClient,
  type MailConnectResult,
  type MailStatus,
} from "@daimon/core";

import { hostHeaders } from "./http";
import { LOCAL_HOST_BASE_URL } from "../voice/endpoints";

/**
 * El correo desde el escritorio. El contrato y el cliente viven en `@daimon/core`;
 * acá sólo se le dice a qué host hablarle y con qué cabeceras, igual que `botsApi.ts`.
 */
export { MAIL_HOST_OUTDATED, MailError, MailNotAvailable };
export type { MailAccount, MailConnectResult, MailStatus };

const client: MailClient = createMailClient({
  baseUrl: LOCAL_HOST_BASE_URL,
  // Toda llamada al host lleva la sesión y la clave (ver `hostHeaders`).
  headers: hostHeaders,
  // Se busca `fetch` en cada llamada, no al cargar el módulo: los tests lo reemplazan.
  fetch: (url, init) => fetch(url, init),
});

export const fetchMailStatus = (): Promise<MailStatus> => client.fetchStatus();
export const saveMailClient = (clientId: string, clientSecret: string): Promise<{ client_id: string }> =>
  client.saveClient(clientId, clientSecret);
export const connectMail = (): Promise<MailConnectResult> => client.connect();
export const disconnectMail = (email: string): Promise<{ revoked: boolean }> => client.disconnect(email);
export const resetMail = (): Promise<void> => client.reset();
