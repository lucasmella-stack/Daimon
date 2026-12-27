import { describe, expect, it } from 'vitest';

import { buildSrcDoc, extractArtifacts, stripArtifactCode } from './artifacts';

const fence = (lang: string, code: string) => `Mirá:\n\`\`\`${lang}\n${code}\n\`\`\`\nListo.`;

describe('extractArtifacts: qué se abre en el canvas', () => {
  it.each([
    ['typescript', 'const a: Array<string> = [];\nfunction f<T>(x: T) { return x > 0; }'],
    ['cpp', 'std::vector<int> v;\nif (a<b && c>d) {}'],
    ['python', 'if a<b and c>d:\n    pass'],
  ])('el código de %s con < y > se queda en el chat, no se esconde', (lang, code) => {
    const content = fence(lang, code);
    expect(extractArtifacts(content)).toEqual([]);
    expect(stripArtifactCode(content)).toContain(code);
  });

  it('lo que es de verdad HTML va al canvas y sale del chat, con o sin lenguaje', () => {
    for (const lang of ['html', 'svg', '']) {
      const content = fence(lang, '<div>hola</div>');
      const [artifact] = extractArtifacts(content);
      expect(artifact?.html).toBe('<div>hola</div>');
      expect(artifact?.language).toBe(lang || 'html');
      expect(stripArtifactCode(content)).not.toContain('<div>');
    }
  });

  it('un bloque sin lenguaje y sin etiquetas se queda en el chat', () => {
    expect(extractArtifacts(fence('', 'npm install'))).toEqual([]);
  });

  it('un bloque cortado por la mitad igual se abre, y dos bloques son dos', () => {
    expect(extractArtifacts('```html\n<p>cortado')[0]?.html).toBe('<p>cortado');
    expect(extractArtifacts(`${fence('html', '<i>a</i>')}\n${fence('html', '<b>b</b>')}`)).toHaveLength(2);
  });

  it('el mismo código da el mismo id, y otro código otro', () => {
    const id = (code: string) => extractArtifacts(fence('html', code))[0]?.id;
    expect(id('<p>a</p>')).toBe(id('<p>a</p>'));
    expect(id('<p>a</p>')).not.toBe(id('<p>b</p>'));
  });
});

describe('buildSrcDoc: dónde va Tailwind', () => {
  const CDN = 'cdn.tailwindcss.com';

  it('sin clases de Tailwind no se pide nada afuera', () => {
    expect(buildSrcDoc('<p class="propia">a</p>')).not.toContain(CDN);
    expect(buildSrcDoc('<html><body><p>a</p></body></html>')).toBe('<html><body><p>a</p></body></html>');
  });

  it('con clases se agrega una sola vez, en el lugar del documento que corresponde', () => {
    expect(buildSrcDoc('<html><head></head><p class="bg-red-500">a</p></html>')).toMatch(/<head>\s*<script src="https:\/\/cdn\.tailwindcss\.com"/);
    expect(buildSrcDoc('<html><p class="flex">a</p></html>')).toMatch(/<html>\s*<head>\s*<script/);
    expect(buildSrcDoc('<body class="flex">a</body>')).toMatch(/^<script src="https:\/\/cdn\.tailwindcss\.com"><\/script>.*<body/s);
    const yaTiene = '<html><head><script src="https://cdn.tailwindcss.com"></script></head><p class="flex">a</p></html>';
    expect(buildSrcDoc(yaTiene)).toBe(yaTiene);
  });
});
