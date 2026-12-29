import { expect, it } from 'vitest';

/** La pantalla vieja de login no se monta en ningún lado. */
const sources = import.meta.glob<string>(['./**/*.{tsx,css}', '!./**/*.test.tsx', '!./components/auth/LoginScreen.tsx'], { query: '?raw', import: 'default', eager: true });

const lines = Object.entries(sources).flatMap(([path, text]) => text.split('\n').map((line) => ({ path, line: line.trim() })));

/**
 * WebKitGTK 2.52 (la ventana de Linux) pinta un cuadrado negro del tamaño del difuminado en la esquina de la capa
 * cuando repinta lejos de un elemento con `drop-shadow` o `blur`. 28/12/2026: la sombra del logo en la lista de bots
 * tapaba el ☰ en los temas claros. No lo hacen `box-shadow`, los degradés ni un `blur` con capa propia (`transform-gpu`).
 */
it('nada en la ventana usa drop-shadow: la sombra va con box-shadow', () => {
  expect(lines.filter(({ line }) => /drop-shadow[(-]/.test(line))).toEqual([]);
});

it('un desenfoque va con capa propia', () => {
  /** Medidos en la ventana, sin mancha: a los ojitos los recorta su caja y el del login está animado. */
  const measured = ['./components/bubble/CrtEyes.tsx', './components/auth/MinimalLoginScreen.tsx'];
  const loose = lines.filter(({ path, line }) => /(?<![\w-])blur-(\w|\[)|filter: *blur\(/.test(line) && !line.includes('transform-gpu') && !measured.includes(path));
  expect(loose).toEqual([]);
});
