// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { chatImageMime, photoFromDataUrl, photoSrc, readImageFile } from './photoAttachment';

describe('photoAttachment', () => {
  it('de un data URL saca el tipo y los datos, y vuelve al mismo data URL', () => {
    const photo = photoFromDataUrl('data:image/webp;base64,QUJD');
    expect(photo).toEqual({ base64: 'QUJD', mime: 'image/webp' });
    expect(photoSrc(photo!)).toBe('data:image/webp;base64,QUJD');
  });

  it('lo que no es una imagen en base64 no es una foto', () => {
    expect(photoFromDataUrl('data:text/plain;base64,QUJD')).toBeNull();
    expect(photoFromDataUrl('hola')).toBeNull();
  });

  it('al chat le dice el tipo real, para que el modelo lea bien los bytes', () => {
    expect(chatImageMime({ base64: 'x', mime: 'image/jpeg' })).toBe('jpeg');
    expect(chatImageMime({ base64: 'x', mime: 'image/webp' })).toBe('webp');
    expect(chatImageMime({ base64: 'x', mime: 'image/gif' })).toBe('gif');
  });

  it('sólo entran los formatos que los modelos leen: SVG o HEIC no son fotos', async () => {
    const svg = new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' });
    const heic = new File(['x'], 'foto.heic', { type: 'image/heic' });
    await expect(readImageFile(svg)).resolves.toBeNull();
    await expect(readImageFile(heic)).resolves.toBeNull();
  });

  it('lee un archivo de imagen pegado', async () => {
    const file = new File([new Uint8Array([65, 66, 67])], 'captura.png', { type: 'image/png' });
    await expect(readImageFile(file)).resolves.toEqual({ base64: 'QUJD', mime: 'image/png' });
  });

  it('un archivo que no es imagen no se adjunta como foto', async () => {
    const file = new File(['hola'], 'nota.txt', { type: 'text/plain' });
    await expect(readImageFile(file)).resolves.toBeNull();
  });
});
