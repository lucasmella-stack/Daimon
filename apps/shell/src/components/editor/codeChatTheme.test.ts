import { describe, expect, it } from 'vitest';

import css from '../../index.css?raw';

/** El cuerpo del primer bloque cuyo selector, al principio de una línea, es `selector`. */
function block(selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, `falta el bloque ${selector}`).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
}

describe('la conversación de Código', () => {
  it('en los temas oscuros el fondo sube un escalón: el casi negro cansa la vista', () => {
    // Lucas, 1/11: más calmo. Queda entre el fondo y la tarjeta de cada tema, nunca más oscuro.
    expect(block('[data-editor-theme]')).toMatch(/--ed-chat-bg:\s*color-mix\(in oklab, var\(--ed-card\) \d+%, var\(--ed-bg\)\)/);
  });

  it('el texto de lectura baja un poco contra el fondo, sin perder el tono de cada tema', () => {
    expect(block('[data-editor-theme]')).toMatch(/--ed-read:\s*color-mix\(in oklab, var\(--ed-text\) \d+%, var\(--ed-chat-bg\)\)/);
  });

  it('el tema oscuro usa grises cálidos, los de la barra lateral: sin tinte azul', () => {
    for (const name of ['--ed-bg', '--ed-card', '--ed-text', '--ed-muted']) {
      const hex = block('[data-editor-theme="dark"]').match(new RegExp(`${name}: #([0-9a-f]{6})`))![1]!;
      const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
      expect(b, name).toBeLessThanOrEqual(r);
      expect(r - b, name).toBeLessThanOrEqual(6);
      expect(g, name).toBeLessThanOrEqual(r);
    }
  });

  it('en todos los temas claros el fondo apenas se oscurece', () => {
    // Todos los bloques de tema del editor con `color-scheme: light`: el test no
    // depende de una lista a mano (con dos nombres, Auro quedó gris medio).
    const lightThemes = [...css.matchAll(/\n(\[data-editor-theme="[^"]+"\]) \{[^}]*color-scheme: light/g)].map((m) => m[1]!);
    expect(lightThemes.length).toBeGreaterThanOrEqual(3);
    for (const selector of lightThemes) {
      const match = block(selector).match(/--ed-chat-bg:\s*color-mix\(in oklab, var\(--ed-bg\) (\d+)%/);
      expect(match, selector).not.toBeNull();
      expect(Number(match![1])).toBeGreaterThanOrEqual(90);
    }
  });

  it('con el chat de Código en pantalla no hay rayitas', () => {
    expect(css).toMatch(/:root:has\(\[data-code-chat\]\) body::after\s*\{[^}]*display:\s*none/);
  });
});
