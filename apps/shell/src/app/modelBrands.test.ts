import { describe, expect, it } from 'vitest';

import { partMaker } from './modelBrands';

/** Los logos que hay de verdad en `public/providers`, por nombre de archivo. */
const LOGOS = new Set(Object.keys(import.meta.glob('../../public/providers/*.svg')).map((path) => path.split('/').pop()));

describe('partMaker: de quién es cada modelo que trae Daimon-O', () => {
  // Los cuatro del catálogo del host (`model_catalog.py`, `parts` de daimon-o).
  it.each([
    ['Gemma 4 E2B', 'Google Gemini'],
    ['GLM-OCR', 'Z.ai / GLM'],
    ['Qwen3-VL 2B', 'Qwen'],
    ['Mellum 2.1', 'JetBrains'],
  ])('%s es de %s, y su logo existe en el disco', (part, maker) => {
    const info = partMaker(part);
    expect(info?.name).toBe(maker);
    // Un logo que no está en `public/providers` se dibuja roto sin que ninguna prueba de DOM lo note.
    expect(LOGOS.has(info?.logo)).toBe(true);
  });

  it('uno que no conoce no lleva logo de otro', () => {
    expect(partMaker('Modelo sin autor conocido')).toBeUndefined();
    expect(partMaker('  mellum 3')).toMatchObject({ id: 'jetbrains' });
  });
});
