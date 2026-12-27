// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

import { ArtifactCanvas } from './ArtifactCanvas';
import { CANVAS_STATE_MESSAGE, withCanvasReporter } from './artifacts';

beforeAll(() => {
  // jsdom no trae ResizeObserver; el canvas lo usa para medir su panel.
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const ARTIFACT = { id: 'a1', title: 'Prototipo', html: '<div class="p-4">hola</div>' };
const frame = () => screen.getByTitle('Prototipo') as HTMLIFrameElement;

// El prototipo es HTML que escribió el modelo, y se abre solo. Con
// `allow-same-origin` ese HTML tenía el origen de la app: podía leer
// `localStorage` (la API key), mandar turnos de chat y, desde que existe la
// captura nativa, sacar la pantalla sin ningún diálogo (optimus, 6/10/2026).
describe('ArtifactCanvas: el prototipo corre aislado de la app', () => {
  it('el marco no comparte origen con la app', () => {
    render(<ArtifactCanvas artifact={ARTIFACT} onClose={() => {}} />);

    const sandbox = frame().getAttribute('sandbox') ?? '';
    expect(sandbox).toContain('allow-scripts');
    expect(sandbox).not.toContain('allow-same-origin');
  });

  it('el documento del prototipo lleva adentro el aviso de cómo quedó', () => {
    render(<ArtifactCanvas artifact={ARTIFACT} onClose={() => {}} />);
    expect(frame().getAttribute('srcdoc')).toContain(CANVAS_STATE_MESSAGE);
  });

  // Aislado ya no se le puede mirar el documento por dentro: el prototipo avisa él si quedó vacío.
  it('si el prototipo avisa que quedó vacío, se muestra el código que llegó', () => {
    render(<ArtifactCanvas artifact={ARTIFACT} onClose={() => {}} />);
    const source = frame().contentWindow;

    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: CANVAS_STATE_MESSAGE, empty: true }, source }));
    });

    expect(screen.getByText(/El prototipo no tiene nada que mostrar/)).toBeTruthy();
  });

  it('un prototipo con contenido se queda a la vista', () => {
    render(<ArtifactCanvas artifact={ARTIFACT} onClose={() => {}} />);
    const source = frame().contentWindow;

    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: CANVAS_STATE_MESSAGE, empty: false }, source }));
    });

    expect(screen.queryByText(/El prototipo no tiene nada que mostrar/)).toBeNull();
    expect(frame()).toBeTruthy();
  });

  // Cualquier otra ventana (u otro marco) puede mandar mensajes: sólo vale el del prototipo.
  it('un aviso que no viene del marco del prototipo se ignora', () => {
    render(<ArtifactCanvas artifact={ARTIFACT} onClose={() => {}} />);

    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: CANVAS_STATE_MESSAGE, empty: true }, source: window }));
    });

    expect(screen.queryByText(/El prototipo no tiene nada que mostrar/)).toBeNull();
  });
});

describe('ArtifactCanvas: abrirlo en una pestaña del navegador', () => {
  it('en la web, lo que se abre es la página aislada y no el HTML del modelo a secas', async () => {
    const blobs: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return 'blob:prueba';
    });
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL }));
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    render(<ArtifactCanvas artifact={ARTIFACT} onClose={() => {}} />);

    await act(async () => { screen.getByTitle('Abrir en nueva pestaña').click(); });

    expect(open).toHaveBeenCalledWith('blob:prueba', '_blank');
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(blobs[0]!);
    });
    const page = new DOMParser().parseFromString(text, 'text/html');
    const inner = page.querySelector('iframe');
    expect(inner?.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(inner?.getAttribute('srcdoc')).toBe(ARTIFACT.html);
    // Fuera del marco aislado no corre nada del prototipo.
    expect(page.body.textContent).not.toContain('hola');
    open.mockRestore();
  });
});

describe('withCanvasReporter: el aviso viaja dentro del documento', () => {
  it('va en el <head>, antes del contenido, para que un prototipo cortado igual avise', () => {
    const doc = withCanvasReporter('<!DOCTYPE html>\n<html><head><title>x</title></head><body><p>hola</p></body></html>');
    expect(doc.indexOf(CANVAS_STATE_MESSAGE)).toBeGreaterThan(doc.indexOf('<head>'));
    expect(doc.indexOf(CANVAS_STATE_MESSAGE)).toBeLessThan(doc.indexOf('<title>'));
    // El doctype sigue primero: un script antes lo pondría en modo quirks.
    expect(doc.startsWith('<!DOCTYPE html>')).toBe(true);
  });

  it('sin <head> entra después de <html>, y sin nada, adelante', () => {
    expect(withCanvasReporter('<html><body>x</body></html>')).toMatch(/^<html><script>[\s\S]*<\/script><body>/);
    expect(withCanvasReporter('<body>x</body>').startsWith('<script>')).toBe(true);
  });
});
