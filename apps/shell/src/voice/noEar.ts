import { getWhisper } from "../app/sensesApi";
import { whisperMissing } from "../app/whisperSummary";

/**
 * Por qué no hay quien transcriba. El paquete no trae el modelo del oído: hasta que se instala, eso es
 * lo que falta; instalado, o sin saberlo, es que todavía está arrancando o se está reiniciando.
 */
export async function noEarReason(): Promise<string> {
  const whisper = await getWhisper().catch(() => null);
  return whisper && whisperMissing(whisper)
    ? "Falta el oído. Se instala en Cerebro → Modelos → Transcripción."
    : "El oído todavía no contesta. Probá de nuevo en unos segundos.";
}
