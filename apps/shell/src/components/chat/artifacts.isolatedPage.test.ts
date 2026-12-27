// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { buildSrcDoc, CANVAS_SANDBOX, CANVAS_STATE_MESSAGE, CANVAS_STORAGE, isolatedPage, withCanvasReporter } from './artifacts';

const parse = (page: string) => new DOMParser().parseFromString(page, 'text/html');

// En el navegador, "Abrir en nueva pestaña" abría un `blob:` con el HTML del modelo. Un
// blob hereda el origen de quien lo crea: en esa pestaña el prototipo leía el
// `localStorage` de Daimon (la key incluida) y hablaba con el host como la app. El lienzo
// ya corría aislado; esta salida había quedado afuera (optimus, 7/10/2026).
describe('isolatedPage: el prototipo en una pestaña propia, sin el origen de la app', () => {
  it('el prototipo va dentro de un marco aislado, entero y sin tocar', () => {
    const html = '<!DOCTYPE html><html><body><p class="a">hola & "chau"</p><script>var x = 1 < 2;</script></body></html>';
    const page = parse(isolatedPage(html, 'Mi prototipo'));

    const frames = page.querySelectorAll('iframe');
    expect(frames).toHaveLength(1);
    expect(frames[0]!.getAttribute('srcdoc')).toBe(html);
    expect(frames[0]!.getAttribute('sandbox')).toBe(CANVAS_SANDBOX);
    expect(page.title).toBe('Mi prototipo');
  });

  it('la caja no le da el origen de la app', () => {
    expect(CANVAS_SANDBOX.split(' ')).not.toContain('allow-same-origin');
    expect(CANVAS_SANDBOX.split(' ')).toContain('allow-scripts');
  });

  it('un prototipo que intenta salirse del marco no logra correr nada en la página', () => {
    const hostile = '"></iframe><script>window.pwned = 1</script><img src=x onerror="window.pwned = 2">';
    const page = parse(isolatedPage(hostile, '</title><script>window.pwned = 3</script>'));

    expect(page.querySelectorAll('script')).toHaveLength(0);
    expect(page.querySelectorAll('img')).toHaveLength(0);
    expect(page.querySelectorAll('iframe')).toHaveLength(1);
    expect(page.querySelector('iframe')!.getAttribute('srcdoc')).toBe(hostile);
  });
});

// `<head[^>]*>` también calza con `<header ...>`, que es de lo más común en un prototipo.
describe('un <header> no es el <head>', () => {
  it('un fragmento que empieza con <header> se envuelve en un documento como cualquier otro', () => {
    const doc = buildSrcDoc('<header class="bg-red-500">Hola</header>');

    expect(doc.startsWith('<!DOCTYPE html>')).toBe(true);
    const parsed = parse(doc);
    expect(parsed.head.querySelector('script[src*="tailwindcss"]')).not.toBeNull();
    expect(parsed.body.querySelector('header')!.querySelector('script')).toBeNull();
  });

  it('en un documento sin <head>, Tailwind y el aviso no se meten dentro del <header>', () => {
    const html = '<!DOCTYPE html><html><body><header class="flex p-4">Hola</header></body></html>';
    const doc = withCanvasReporter(buildSrcDoc(html));

    expect(doc).toContain(CANVAS_STATE_MESSAGE);
    expect(doc).toContain('cdn.tailwindcss.com');
    expect(parse(doc).body.querySelector('header')!.querySelector('script')).toBeNull();
  });

  it('un documento que sólo trae <body> también recibe Tailwind, antes del cuerpo', () => {
    const doc = buildSrcDoc('<body class="flex p-4"><p>hola</p></body>');

    expect(doc).toContain('cdn.tailwindcss.com');
    expect(doc.indexOf('cdn.tailwindcss.com')).toBeLessThan(doc.indexOf('<body'));
    expect(parse(doc).body.textContent).toContain('hola');
  });

  it('un comentario antes del doctype no manda el aviso adelante de todo', () => {
    const doc = withCanvasReporter('<!-- generado -->\n<!DOCTYPE html>\n<p>hola</p>');

    expect(doc.startsWith('<!-- generado -->\n<!DOCTYPE html>')).toBe(true);
    expect(doc).toContain(CANVAS_STATE_MESSAGE);
  });

  it('con doctype pero sin <html> ni <head>, el aviso entra después del doctype', () => {
    const doc = withCanvasReporter('<!DOCTYPE html>\n<p>hola</p>');

    expect(doc.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(doc).toContain(CANVAS_STATE_MESSAGE);
  });
});


// Sin origen, tocar `localStorage` tira SecurityError: una app generada que guarda su lista
// se quedaba a mitad del clic ("Mis tareas" vaciaba el campo y seguía en 0 tareas).
describe('CANVAS_STORAGE: el prototipo aislado puede guardar mientras está abierto', () => {
  const sandboxed = () => {
    const page = {} as Record<string, unknown>;
    for (const name of ['localStorage', 'sessionStorage']) {
      Object.defineProperty(page, name, {
        configurable: true,
        get() {
          throw new DOMException('denied', 'SecurityError');
        },
      });
    }
    new Function('window', CANVAS_STORAGE)(page);
    return page as unknown as { localStorage: Storage; sessionStorage: Storage };
  };

  it('guarda y lee en memoria', () => {
    const { localStorage } = sandboxed();
    localStorage.setItem('tareas', JSON.stringify(['uno']));
    expect(localStorage.getItem('tareas')).toBe('["uno"]');
    expect(localStorage.length).toBe(1);
    expect(localStorage.key(0)).toBe('tareas');
    localStorage.removeItem('tareas');
    expect(localStorage.getItem('tareas')).toBeNull();
  });

  it('un valor no texto se guarda como texto, igual que el de verdad', () => {
    const { sessionStorage } = sandboxed();
    sessionStorage.setItem('n', 3 as unknown as string);
    expect(sessionStorage.getItem('n')).toBe('3');
  });

  it('va antes que el código del prototipo', () => {
    const doc = withCanvasReporter('<!DOCTYPE html><html><head><script>localStorage.getItem("a")</script></head></html>');
    expect(doc.indexOf(CANVAS_STORAGE)).toBeGreaterThan(-1);
    expect(doc.indexOf(CANVAS_STORAGE)).toBeLessThan(doc.indexOf('localStorage.getItem("a")'));
  });
});
