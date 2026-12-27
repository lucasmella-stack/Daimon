import { hostHeaders } from '../app/http';
import { logger } from '../app/logger';
import { LOCAL_TARGET } from '../app/modelTags';
import { getSense } from '../app/sensesApi';
import { CLOUD_STT_URL, LOCAL_WHISPER_BASE_URL } from './endpoints.js';

/**
 * A quién le manda el dictado su audio: al whisper-server local o, si en Modelos
 * se eligió un motor de nube, al host (que habla el mismo `POST /inference` y
 * por detrás llama al proveedor). Nace en local: el audio del micrófono no sale
 * de la máquina hasta que la persona lo elige.
 */
let cloud = false;

export function setSttCloud(value: boolean): void {
  cloud = value;
}

export function sttIsCloud(): boolean {
  return cloud;
}

export function sttBaseUrl(): string {
  return cloud ? CLOUD_STT_URL : LOCAL_WHISPER_BASE_URL;
}

/** Al host se le habla con sus cabeceras; al whisper-server local, sin ninguna. */
export function sttHeaders(): Record<string, string> | undefined {
  return cloud ? hostHeaders() : undefined;
}

/** Lee del host qué motor está elegido. Si el host no contesta, queda en local. */
export async function loadSttRoute(): Promise<void> {
  try {
    const route = await getSense('stt');
    cloud = route.target !== LOCAL_TARGET && route.available !== false;
  } catch (cause) {
    logger.warn('No se pudo leer el motor de transcripción; se usa el local:', cause);
    cloud = false;
  }
}
