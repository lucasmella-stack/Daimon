import { describe, expect, it } from 'vitest';

import { askedKeys, withoutKeyMarks } from './projectVault';

describe('lo que pide un agente', () => {
  it('saca los nombres, una vez cada uno, y no se confunde con otras marcas', () => {
    expect(askedKeys('Falta [[clave:STRIPE_KEY]] y [[clave: DB_URL ]]. Otra vez [[clave:STRIPE_KEY]].')).toEqual(['STRIPE_KEY', 'DB_URL']);
    expect(askedKeys('[[clave:]] [[clave:con espacio]] [[otra:X]] clave:X')).toEqual([]);
  });

  it('en la respuesta se lee el nombre, no la marca', () => {
    expect(withoutKeyMarks('Falta [[clave:STRIPE_KEY]].')).toBe('Falta `STRIPE_KEY`.');
  });
});
