/**
 * El formulario corta el manual en `MAX_MANUAL_CHARS` y el host lo rechaza
 * pasado `MAX_CONTENT_CHARS`. Si divergen, el panel deja escribir un manual que
 * el host tira con 400, o corta uno que el host aceptaba.
 *
 * Lee el archivo del host con `?raw`, como `modelTags.mirror.test.ts`: un
 * fixture sería otra copia. Si la constante se mueve o cambia de forma, el
 * extractor tira el motivo; nunca pasa sin comparar nada.
 */
import { describe, expect, it } from 'vitest';

import hostSource from '../../../../../services/host/daimon_host/kernel_modules.py?raw';
import { MAX_MANUAL_CHARS } from './modules';

function hostInt(name: string): number {
  const found = new RegExp(`^${name}\\s*=\\s*([0-9_]+)\\s*$`, 'm').exec(hostSource);
  if (!found?.[1]) throw new Error(`${name} no tiene la forma esperada en kernel_modules.py`);
  return Number(found[1].replaceAll('_', ''));
}

describe('modules · espejo del host', () => {
  it('el límite del manual es el del host', () => {
    expect(MAX_MANUAL_CHARS).toBe(hostInt('MAX_CONTENT_CHARS'));
  });
});
