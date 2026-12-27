import { LOCAL_TARGET } from "../modelTags";
import { parseSlotValue, slotOptions, type SlotOption } from "../teamSlots";
import { audioModels } from "./cloudAudio";

/**
 * Los modelos de nube que se ofrecen para ver: los de las conexiones con
 * credencial, menos los de voz y de oído, que no ven. Tiene un solo dueño
 * porque decide a quién se le pueden mandar las imágenes: la cajita de Visión y el modal de
 * sacar a Daimon armaban cada uno su lista y ya ofrecían cosas distintas (la cajita
 * mostraba un modelo de voz para ver). El host igual prueba el modelo antes de
 * aceptarlo.
 */
export function visionCloudOptions(
  connections: Parameters<typeof slotOptions>[1],
  models: Parameters<typeof slotOptions>[2],
): SlotOption[] {
  return slotOptions("arquitecto", connections, models, null).filter((option) => {
    if (option.value === LOCAL_TARGET) return false;
    const model = parseSlotValue(option.value).model ?? "";
    return audioModels([model], "stt").length === 0 && audioModels([model], "tts").length === 0;
  });
}
