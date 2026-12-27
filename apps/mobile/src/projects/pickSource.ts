import * as DocumentPicker from "expo-document-picker";
import { PROJECT_SOURCE_TYPES } from "@daimon/core";

import { assetBlob } from "../files/assetBlob";

/** Un archivo elegido para subir a un proyecto, listo para el `FormData`. */
export interface PickedSource {
  name: string;
  blob: Blob;
}

/**
 * Elegir un documento del teléfono para un proyecto: PDF, texto o Markdown (lo que lee el RAG).
 * `null` si se canceló. En la web el sistema ya da el archivo; en el teléfono se lo lee de su copia.
 */
export async function pickSource(): Promise<PickedSource | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: [...PROJECT_SOURCE_TYPES],
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (picked.canceled) return null;
  const asset = picked.assets[0];
  if (!asset) return null;
  return { name: asset.name, blob: assetBlob(asset) };
}
