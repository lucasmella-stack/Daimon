import { describe, expect, it } from 'vitest';

import { EYE_STYLE_IDS } from './eyes';
import { MONITOR_ATLAS } from './monitorFrames';
import { DEFAULT_SHELL_COLOR, SHELL_COLOR_IDS, shellAtlasSrc, shellLogoSrc } from './shells';

// Los archivos de public/ que usa el avatar. Un personaje nuevo sin su logo dejaba la
// barra con una imagen rota sin que nada fallara (BrandMark arma la ruta con el id).
const PUBLIC = import.meta.glob('/public/retro/*.webp', { query: '?url', import: 'default' });
const has = (path: string) => `/public${path}` in PUBLIC;

describe('los archivos del avatar existen', () => {
  it.each(EYE_STYLE_IDS)('el logo de la barra de %s', (id) => {
    expect(has(`/retro/logo-${id}-256.webp`)).toBe(true);
  });

  it('el atlas de la carcasa', () => {
    expect(has(MONITOR_ATLAS.src)).toBe(true);
    expect(shellAtlasSrc(DEFAULT_SHELL_COLOR)).toBe(MONITOR_ATLAS.src);
  });

  // Un color sin su hoja dejaba el monitor sin carcasa (sólo los ojos flotando).
  it.each(SHELL_COLOR_IDS)('la hoja de ángulos de la carcasa %s', (color) => {
    expect(has(shellAtlasSrc(color))).toBe(true);
  });

  it.each(SHELL_COLOR_IDS.flatMap((color) => EYE_STYLE_IDS.map((eyes) => [color, eyes] as const)))(
    'el logo de la barra de la carcasa %s con los ojos de %s',
    (color, eyes) => {
      expect(has(shellLogoSrc(color, eyes))).toBe(true);
    },
  );
});
