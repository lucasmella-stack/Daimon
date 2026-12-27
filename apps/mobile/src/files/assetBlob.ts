import { Platform } from "react-native";
import { File } from "expo-file-system";

/**
 * Un archivo elegido (documento, foto o cámara) como `Blob` para el `FormData`. En la web el
 * navegador ya lo da; en el teléfono es el `File` de expo-file-system, que el `fetch` de React
 * Native sube como blob aunque sus tipos no lo digan (de ahí el único cast).
 */
export function assetBlob(asset: { uri: string; file?: Blob | null }): Blob {
  if (Platform.OS === "web" && asset.file) return asset.file;
  return new File(asset.uri) as unknown as Blob;
}
