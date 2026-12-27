import { describe, expect, it } from 'vitest';

import css from './index.css?raw';

const sources = import.meta.glob<string>(['./**/*.tsx', '!./**/*.test.tsx'], { query: '?raw', import: 'default', eager: true });

describe('los textos pastel en los temas claros', () => {
  // `text-rose-300` y compañía se leen sobre fondo oscuro y no sobre uno claro: cada tono que se
  // use tiene que estar en la regla de `index.css` que lo oscurece.
  it('cada tono que usa la app está en la regla que lo oscurece', () => {
    const rule = css.match(/:root:is\(\[data-theme="light"\], \[data-theme="auro"\], \[data-theme="monokai-light"\]\),[^{]*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    const covered = new Set([...rule.matchAll(/\.(text-[\w-]+(?:\\\/\d+)?)/g)].map((match) => match[1]!.replace('\\', '')));
    const pastel = /(?<![\w:-])text-(?:amber|red|sky|violet|indigo|emerald|rose|orange)-[1-4]00(?:\/\d+)?/g;
    const used = new Set(Object.values(sources).flatMap((text) => text.match(pastel) ?? []));
    expect(used.size).toBeGreaterThan(10);
    expect([...used].filter((name) => !covered.has(name))).toEqual([]);
  });
});
