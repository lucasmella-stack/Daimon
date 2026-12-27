import { describe, expect, it } from 'vitest';

import css from '../../index.css?raw';

describe('la entrada de las filas de un menú', () => {
  it('es una animación de CSS que sube 8px y aparece, y al terminar no deja nada puesto (la fila escala al apretarla)', () => {
    expect(css).toMatch(/@keyframes menu-row-in\s*\{[^}]*from\s*\{[^}]*opacity:\s*0[^}]*translateY\(8px\)/);
    expect(css).toMatch(/\.menu-row-in\s*\{[^}]*animation:\s*menu-row-in 250ms[^;]*backwards/);
  });

  it('con movimiento reducido no se anima', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.menu-row-in\s*\{[^}]*animation:\s*none/);
  });
});
