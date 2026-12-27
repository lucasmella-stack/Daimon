import { Platform } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";

import { assetBlob } from "../files/assetBlob";

/** Un adjunto elegido para un pedido de Código, listo para el `FormData`. */
export interface PickedAttachment {
  name: string;
  blob: Blob;
}

export type AttachmentSource = "library" | "camera" | "file";

/**
 * Lo que el host acepta como adjunto de Código (`agent_context.py`): fotos y texto, como el `+` del
 * editor (`AgentPrompt`). Un archivo que no es de éstos lo rechaza el host y se avisa.
 */
const FILE_TYPES = ["image/png", "image/jpeg", "image/webp", "text/*", "application/json", "application/x-yaml", "application/toml", "application/xml"];

/** La galería, la cámara o un archivo del teléfono. `null` si se canceló. */
export async function pickAttachment(source: AttachmentSource): Promise<PickedAttachment | { error: string } | null> {
  if (source === "file") {
    const picked = await DocumentPicker.getDocumentAsync({ type: FILE_TYPES, copyToCacheDirectory: true, multiple: false });
    if (picked.canceled || !picked.assets[0]) return null;
    const asset = picked.assets[0];
    return { name: asset.name, blob: assetBlob(asset) };
  }
  if (source === "camera") {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) return { error: "Sin permiso para la cámara." };
  }
  // Calidad 0,6, como las fotos de las charlas: una foto entera pesa de más para el modelo y la red.
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: "images", quality: 0.6 };
  const result = source === "camera" ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
  const asset = result.canceled ? null : result.assets?.[0];
  if (!asset) return null;
  const name = asset.fileName || `foto-${Date.now().toString(36)}.jpg`;
  // En la web una foto puede venir sin archivo (sólo la dirección): se la lee de ahí.
  if (Platform.OS === "web" && !asset.file) return { name, blob: await (await fetch(asset.uri)).blob() };
  return { name, blob: assetBlob(asset) };
}

/** Los motivos del host vienen en inglés y para el log: los conocidos se dicen bien. */
export function attachmentErrorText(message: string): string {
  if (/image exceeds/i.test(message)) return "La foto pasa de 8 MB.";
  if (/text exceeds/i.test(message)) return "El archivo pasa de 1 MB.";
  if (/UTF-8/i.test(message)) return "Ese archivo no es texto: sólo se adjuntan fotos y archivos de texto o código.";
  if (/empty/i.test(message)) return "El archivo está vacío.";
  if (/unsupported|not allowed|type/i.test(message)) return "Ese tipo de archivo no se puede adjuntar: sólo fotos y texto o código.";
  return message;
}
