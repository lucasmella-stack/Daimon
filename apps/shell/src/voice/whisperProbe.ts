/**
 * ¿Hay un whisper-server respondiendo en `baseUrl`?
 *
 * Servido por la app, la base de Whisper es el origen de la página y un
 * proxy de Vite reenvía `/inference` a :8001. Ahí dos sondeos mienten: `GET /`
 * devuelve el index.html de la SPA (200) y `OPTIONS /inference` lo contesta
 * el propio proxy como preflight CORS (204) sin tocar :8001. Con los dos,
 * Ajustes mostraba Whisper ONLINE con el servidor apagado y el dictado le
 * mandaba el audio a nadie. Un `POST` vacío sí llega al servidor: vivo,
 * responde un 2xx o un 4xx ("falta el archivo"); caído, el proxy devuelve
 * 5xx y la conexión directa falla.
 */
export async function probeWhisperServer(baseUrl: string, timeoutMs = 1500): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl}/inference`, {
      method: 'POST',
      body: new FormData(),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.status < 500;
  } catch {
    return false;
  }
}
