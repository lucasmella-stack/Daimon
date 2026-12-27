/**
 * Hablationx desde el shell: el cliente del core con la clave y la sesión del host, como los bots.
 */
import { createHablationxClient, type HablationxClient } from "@daimon/core";

import { hostHeaders } from "./http";
import { LOCAL_HOST_BASE_URL } from "../voice/endpoints";

export const hablationxClient: HablationxClient = createHablationxClient({
  baseUrl: LOCAL_HOST_BASE_URL,
  headers: hostHeaders,
  // Se busca `fetch` en cada llamada: los tests lo reemplazan.
  fetch: (url, init) => fetch(url, init),
});
