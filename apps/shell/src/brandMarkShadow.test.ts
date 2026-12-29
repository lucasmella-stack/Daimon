import { describe, expect, it } from 'vitest';

import css from './minimal-identity.css?raw';

describe('la sombra del logo', () => {
  // Con el selector por src (`logodaimon-256.webp`), cambiar el archivo del logo le
  // sacó la sombra en silencio a todas las marcas. Ahora se engancha al atributo que
  // pone BrandMark.
  it('se engancha a data-brand-mark', () => {
    expect(css).toMatch(/\[data-brand-mark\]::before \{[^}]*box-shadow/);
  });
});
