import { isLikelyHallucination } from "@daimon/core";

/**
 * El texto del dictado, sin lo que Whisper inventa con silencio o ruido («¡Suscríbete!» llegó a la
 * caja del teléfono el 13/12). Vacío si fue un invento: la caja avisa que no se entendió.
 */
export function limpiarDictado(crudo: string): string {
  const texto = crudo.trim();
  return isLikelyHallucination(texto) ? "" : texto;
}
