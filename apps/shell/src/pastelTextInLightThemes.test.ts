import { describe, expect, it } from 'vitest';

import css from './index.css?raw';

const sources = import.meta.glob<string>(['./**/*.tsx', '!./**/*.test.tsx', '!./components/auth/LoginScreen.tsx'], { query: '?raw', import: 'default', eager: true });

describe('los textos pastel en los temas claros', () => {
  // `text-rose-300` y compañía se leen sobre fondo oscuro y no sobre uno claro: cada tono que se
  // use tiene que estar en la regla de `index.css` que lo oscurece.
  // La pantalla de entrada queda afuera: es siempre oscura.
  it('cada tono que usa la app está en la regla que lo oscurece', () => {
    const rule = css.match(/:root:is\(\[data-theme="light"\], \[data-theme="auro"\], \[data-theme="monokai-light"\]\),[^{]*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    const covered = new Set([...rule.matchAll(/\.(text-[\w-]+(?:\\\/\d+)?)/g)].map((match) => match[1]!.replace('\\', '')));
    const pastel = /(?<![\w:-])text-(?:(?:amber|red|sky|violet|indigo|emerald|rose|orange|cyan|fuchsia)-[1-4]00|(?:amber|emerald)-500)(?:\/\d+)?/g;
    const used = new Set(Object.values(sources).flatMap((text) => text.match(pastel) ?? []));
    expect(used.size).toBeGreaterThan(10);
    expect([...used].filter((name) => !covered.has(name))).toEqual([]);
  });

  // El logo del modelo elegido iba al 70 %: en Auro el naranja de Claude quedaba en 1,9:1.
  it('un logo de marca se atenúa sólo en los temas oscuros', () => {
    const faded = /<(?:ModelBrandIcon|ProviderLogo)\b[^>]*?(?<!dark:)\bopacity-\d+|(?<!dark:)\bopacity-\d+[^<>]*>\s*<(?:ModelBrandIcon|ProviderLogo)\b/g;
    expect('<ModelBrandIcon size={14} className="shrink-0 opacity-70" />').toMatch(faded);
    expect('<span className="inline-flex opacity-80">\n  <ProviderLogo provider={p} />').toMatch(faded);
    expect(Object.entries(sources).flatMap(([file, text]) => (text.match(faded) ?? []).map((use) => `${file}: ${use}`))).toEqual([]);
  });
});
