import { describe, expect, it } from 'vitest';

import css from '../index.css?raw';
import { isLightTheme, THEME_OPTIONS } from './themes';

/**
 * Cada tema de la lista tiene que existir en el CSS, y lo que depende de "es
 * claro" tiene que cubrir a todos los claros. El ícono del Hårband quedó blanco
 * sobre blanco en Auro porque su regla sólo nombraba a `light`.
 */


describe('los temas en index.css', () => {
  it.each(THEME_OPTIONS.map((o) => o.id))('%s tiene su paleta y la del editor', (id) => {
    expect(css).toContain(`:root[data-theme="${id}"]`);
    expect(css).toContain(`[data-editor-theme="${id}"]`);
  });

  it.each(THEME_OPTIONS.filter((o) => isLightTheme(o.id)).map((o) => o.id))(
    'en %s el ícono sólido del Hårband se pinta oscuro',
    (id) => {
      expect(css).toMatch(new RegExp(`:root\\[data-theme="${id}"\\] \\.harband-icon--solid`));
    },
  );

  it.each(['auro', 'auro-dark'])('en %s el lima es para lo elegido, no para el botón de parar', (id) => {
    expect(css).toContain(`:root[data-theme="${id}"] .keycap:not([data-stop-button])`);
  });

  it.each(['auro', 'auro-dark'])('%s trae su tipografía por encima de la elegida', (id) => {
    expect(css).toContain(`:root[data-theme="${id}"][data-font]`);
  });

  it('los utilitarios dark: de Tailwind cubren a Auro oscuro', () => {
    expect(css).toMatch(/@custom-variant dark \([^)]*\[data-theme="auro-dark"\]/);
  });
});
