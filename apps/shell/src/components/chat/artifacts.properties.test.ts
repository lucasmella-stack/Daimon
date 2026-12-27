// @vitest-environment jsdom
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { buildSrcDoc, CANVAS_SANDBOX, CANVAS_STATE_MESSAGE, extractArtifacts, isolatedPage, stripArtifactCode, withCanvasReporter } from './artifacts';

const parse = (page: string) => new DOMParser().parseFromString(page, 'text/html');
const nasty = fc.oneof(
  fc.string(),
  fc.string({ unit: fc.constantFrom('<', '>', '"', "'", '&', '/', 'iframe', 'script', '=', ' ', 'sandbox', '</title>', '</iframe>') }),
);

describe('artifacts: lo que escribe el modelo no se escapa de la caja', () => {
  it('sea cual sea el HTML o el título, hay un solo marco, con su caja, y el HTML llega entero', () => {
    fc.assert(
      fc.property(nasty, nasty, (html, title) => {
        const page = parse(isolatedPage(html, title));
        const frames = page.querySelectorAll('iframe');
        expect(frames).toHaveLength(1);
        expect(frames[0]!.getAttribute('sandbox')).toBe(CANVAS_SANDBOX);
        expect(frames[0]!.getAttribute('srcdoc')).toBe(html);
        expect(page.querySelectorAll('script')).toHaveLength(0);
      }),
    );
  });

  it('el aviso de estado llega al prototipo aunque su HTML venga cortado o con trampas', () => {
    const pieces = fc.constantFrom('<!DOCTYPE html>', '<html>', '<head>', '<body>', '<!-- <head> -->', '<script>var a = 1</script>', '<p class="bg-red">hola</p>', '</html>', '<title><head></title>', 'texto');
    fc.assert(
      fc.property(fc.array(pieces, { maxLength: 8 }).map((parts) => parts.join('')), (html) => {
        const page = parse(withCanvasReporter(buildSrcDoc(html)));
        const scripts = [...page.querySelectorAll('script')].map((script) => script.textContent ?? '');
        expect(scripts.some((text) => text.includes(CANVAS_STATE_MESSAGE))).toBe(true);
      }),
    );
  });

  it('extraer y limpiar no rompen con cualquier respuesta', () => {
    const fenced = fc.string().map((body) => `antes\n\`\`\`html\n${body}\n\`\`\`\ndespués`);
    fc.assert(
      fc.property(fc.oneof(nasty, fenced), (content) => {
        expect(Array.isArray(extractArtifacts(content))).toBe(true);
        expect(typeof stripArtifactCode(content)).toBe('string');
      }),
    );
  });
});
