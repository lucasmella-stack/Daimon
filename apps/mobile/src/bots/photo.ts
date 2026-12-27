import * as ImagePicker from "expo-image-picker";

/** Lo mismo que acepta el host (`MAX_IMAGE_BYTES` en `bots/turn.py`). */
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

const ACCEPTED = new Set(["image/png", "image/jpeg", "image/webp"]);

export type PhotoSource = "library" | "camera";

/** Una foto elegida, lista para viajar con el mensaje, o por qué no se pudo. */
export type PickedPhoto = { ok: true; dataUrl: string } | { ok: false; reason: string } | null;

/**
 * La foto como data URL, que es lo que el host recibe. Con `base64` el selector
 * devuelve JPEG (salvo un PNG en iOS, que no se comprime); en la web, la `uri` ya
 * es un data URL.
 */
export function photoDataUrl(asset: Pick<ImagePicker.ImagePickerAsset, "base64" | "mimeType" | "uri">): PickedPhoto {
  let dataUrl: string;
  if (asset.base64) {
    const mime = asset.mimeType && ACCEPTED.has(asset.mimeType) ? asset.mimeType : "image/jpeg";
    dataUrl = `data:${mime};base64,${asset.base64}`;
  } else if (/^data:image\/(png|jpeg|webp);base64,/.test(asset.uri)) {
    dataUrl = asset.uri;
  } else {
    return { ok: false, reason: "Esa imagen no se puede mandar: tiene que ser una foto (JPG, PNG o WebP)." };
  }
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  if ((base64.length * 3) / 4 > MAX_PHOTO_BYTES) {
    return { ok: false, reason: "La foto pasa de 8 MB." };
  }
  return { ok: true, dataUrl };
}

/**
 * Abre la galería o la cámara y devuelve la foto elegida; `null` si la persona se
 * arrepintió. Comprime (calidad 0,6): una foto de teléfono entera pesa de más para
 * el modelo y para la red de la casa.
 */
export async function pickPhoto(source: PhotoSource): Promise<PickedPhoto> {
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: "images", quality: 0.6, base64: true };
  if (source === "camera") {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) return { ok: false, reason: "Sin permiso para la cámara." };
  }
  const result =
    source === "camera" ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
  if (result.canceled || !result.assets?.[0]) return null;
  return photoDataUrl(result.assets[0]);
}
