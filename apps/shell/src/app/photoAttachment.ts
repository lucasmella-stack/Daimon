/** Una foto adjunta a un mensaje: los datos en base64 (sin `data:`) y su tipo (`image/png`). */
export interface PhotoAttachment {
  base64: string;
  mime: string;
}

export const photoSrc = (photo: PhotoAttachment) => `data:${photo.mime};base64,${photo.base64}`;

export function photoFromDataUrl(url: string): PhotoAttachment | null {
  const match = /^data:(image\/[\w.+-]+);base64,(.+)$/.exec(url);
  return match ? { mime: match[1]!, base64: match[2]! } : null;
}

/** Los formatos que leen los modelos; un SVG o un HEIC no se adjuntan como foto. */
const CHAT_IMAGE_TYPES = ['png', 'jpeg', 'webp', 'gif'] as const;
export type ChatImageMime = (typeof CHAT_IMAGE_TYPES)[number];

/** El tipo que va en el `data:` del mensaje: el real, así el modelo lee bien los bytes. */
export function chatImageMime(photo: PhotoAttachment): ChatImageMime {
  const subtype = photo.mime.replace('image/', '');
  return (CHAT_IMAGE_TYPES as readonly string[]).includes(subtype) ? (subtype as ChatImageMime) : 'png';
}

/** Una imagen pegada o elegida. `null` si el archivo no es una imagen o no se pudo leer. */
export function readImageFile(file: File): Promise<PhotoAttachment | null> {
  if (!(CHAT_IMAGE_TYPES as readonly string[]).includes(file.type.replace('image/', ''))) return Promise.resolve(null);
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? photoFromDataUrl(reader.result) : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}
