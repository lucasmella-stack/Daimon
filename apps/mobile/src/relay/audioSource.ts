/**
 * El audio de una respuesta para el reproductor. En casa, la dirección de la puerta con la llave, como siempre.
 * Por el relevo el reproductor no puede pedirlo solo (va sellado): se baja entero y se le da el archivo.
 */
import { File, Paths } from "expo-file-system";

import { currentPairing, hostHeaders, hostRequest, hostUrl } from "../bots/client";
import { toHex, randomBytes } from "./crypto";
import { hasRelay, pickRoute } from "./transport";

export interface AudioSource {
  uri: string;
  headers?: Record<string, string>;
}

let lastFile: File | null = null;

export async function audioSource(path: string): Promise<AudioSource> {
  const pairing = currentPairing();
  if (!pairing || !hasRelay(pairing) || (await pickRoute(pairing)) === "direct") {
    return { uri: `${hostUrl()}${path}`, headers: hostHeaders() };
  }
  const res = await hostRequest(path);
  if (!res.ok) throw new Error(`No pude traer el audio (HTTP ${res.status}).`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  // Uno por vez: el anterior ya no se escucha.
  try {
    lastFile?.delete();
  } catch {
    // Ya no estaba.
  }
  const file = new File(Paths.cache, `voz-${toHex(randomBytes(6))}.audio`);
  file.write(bytes);
  lastFile = file;
  return { uri: file.uri };
}
