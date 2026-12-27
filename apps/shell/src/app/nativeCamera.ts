import { readImageFile, type PhotoAttachment } from './photoAttachment';

/**
 * Saca una foto (un selector de archivos con `capture`, que en el teléfono abre la cámara) y
 * la devuelve con su tipo, para dejarla en el input del chat.
 *
 * `null` si la persona cancela.
 */
export function capturePhoto(): Promise<PhotoAttachment | null> {
  return pickImageFile();
}

/** Un <input type="file" accept="image/*" capture>. */
function pickImageFile(): Promise<PhotoAttachment | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.setAttribute('capture', 'environment');
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      void readImageFile(file).then(resolve);
    };
    input.click();
  });
}
