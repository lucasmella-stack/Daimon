import { audioModels } from "@daimon/core";

import { audioCacheDelete, audioCacheList } from "../../voice/audioCacheStorage";

// El filtro vive en el core: el teléfono ofrece los mismos modelos.
export { audioModels } from "@daimon/core";

export const SENSE_NAME = { stt: "transcripción", tts: "voz" } as const;

/**
 * Qué puede ofrecer la nube para un sentido: `pending` mientras falta el
 * catálogo de alguna conexión, `none` si ya llegaron todos y ninguno trae audio.
 */
export function audioOffer(connections: { id: string }[], models: Record<string, string[]>, sense: "stt" | "tts"): "none" | "pending" | "some" {
  if (connections.some((connection) => audioModels(models[connection.id] ?? [], sense).length > 0)) return "some";
  return connections.some((connection) => models[connection.id] === undefined) ? "pending" : "none";
}

/**
 * Borra las frases cacheadas de la voz de nube. La caché se indexa por perfil, y
 * el de nube es uno solo: sin esto, cambiar de modelo o de voz seguía sonando
 * con el audio del anterior para las frases ya dichas.
 */
export async function clearCloudVoiceCache(voiceRef: string): Promise<void> {
  const phrases = await audioCacheList();
  await Promise.all(phrases.filter((phrase) => phrase.voiceId === voiceRef).map((phrase) => audioCacheDelete(phrase.text, phrase.voiceId)));
}
