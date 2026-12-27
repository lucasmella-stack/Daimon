// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { splitDomains } from '../../app/cookiesApi';
import { BrowserCookiesSection } from './BrowserCookiesSection';

const PERFILES = [
  { id: 'chromium-1', browser: 'Chromium', profile: 'Default', label: 'Chromium · Default' },
  { id: 'firefox-1', browser: 'Firefox', profile: 'default', label: 'Firefox · default' },
];

function host(options: { importados?: { domain: string; count: number; source: string; imported_at: string }[]; perfiles?: typeof PERFILES; sinRuta?: boolean } = {}) {
  let importados = [...(options.importados ?? [])];
  const llamadas: { path: string; method: string; body?: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url, 'http://localhost').pathname;
      const method = init?.method ?? 'GET';
      llamadas.push({ path, method, body: init?.body as string | undefined });
      if (options.sinRuta) return Response.json({ detail: 'Not Found' }, { status: 404 });
      if (method === 'POST') {
        const { domains } = JSON.parse(init!.body as string);
        importados = [...importados, { domain: domains[0], count: 3, source: 'Chromium · Default', imported_at: 'ahora' }];
        return Response.json({ imported: [{ domain: domains[0], count: 3 }, ...domains.slice(1).map((d: string) => ({ domain: d, count: 0 }))], unreadable: 2 });
      }
      if (method === 'DELETE') {
        importados = importados.filter((i) => !path.endsWith(`/${i.domain}`));
        return Response.json({ ok: true });
      }
      return Response.json({ locked: false, profiles: options.perfiles ?? PERFILES, imported: importados });
    }),
  );
  return llamadas;
}

function abrir() {
  fireEvent.click(screen.getByRole('button', { name: /^Tus sesiones/ }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Tus sesiones del navegador', () => {
  it('el «+» del título abre la cajita de sesiones', async () => {
    host();
    render(<BrowserCookiesSection />);
    expect(await screen.findByText('sin sesiones')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Agregar la sesión de un sitio' }));
    expect(screen.getByRole('button', { name: /^Tus sesiones/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('importa sólo los sitios escritos, del navegador elegido, y dice cuántas no pudo traer', async () => {
    const llamadas = host();
    render(<BrowserCookiesSection />);
    expect(await screen.findByText('sin sesiones')).toBeTruthy();
    abrir();
    fireEvent.change(screen.getByLabelText('Navegador de origen'), { target: { value: 'firefox-1' } });
    fireEvent.change(screen.getByLabelText('Sitios'), { target: { value: 'github.com, notion.so' } });
    fireEvent.click(screen.getByRole('button', { name: 'Importar' }));
    const aviso = (await screen.findByRole('status')).textContent!;
    expect(aviso).toContain('Listo: github.com.');
    expect(aviso).toContain('Sin sesión en: notion.so.');
    expect(aviso).toContain('2 las guarda el llavero');
    expect(JSON.parse(llamadas.find((l) => l.method === 'POST')!.body!)).toEqual({ profile: 'firefox-1', domains: ['github.com', 'notion.so'] });
    expect(await screen.findByText('1 sitio')).toBeTruthy();
    expect(screen.getByText('3 cookies · de Chromium · Default')).toBeTruthy();
  });

  it('sin sitios escritos no deja importar', async () => {
    host();
    render(<BrowserCookiesSection />);
    await screen.findByText('sin sesiones');
    abrir();
    expect((screen.getByRole('button', { name: 'Importar' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('quitar un sitio pide confirmar', async () => {
    const llamadas = host({ importados: [{ domain: 'github.com', count: 2, source: 'Chromium · Default', imported_at: 'ahora' }] });
    render(<BrowserCookiesSection />);
    await screen.findByText('1 sitio');
    abrir();
    fireEvent.click(screen.getByRole('button', { name: 'Quitar' }));
    expect(llamadas.some((l) => l.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Sí, quitar' }));
    await waitFor(() => expect(llamadas.filter((l) => l.method === 'DELETE').map((l) => l.path)).toEqual(['/v1/browser/cookies/github.com']));
    expect(await screen.findByText('sin sesiones')).toBeTruthy();
  });

  it('sin navegadores lo dice', async () => {
    host({ perfiles: [] });
    render(<BrowserCookiesSection />);
    expect(await screen.findByText('sin navegadores')).toBeTruthy();
    abrir();
    expect(screen.getByText(/No encontré navegadores/)).toBeTruthy();
  });

  it('con un host viejo lo dice', async () => {
    host({ sinRuta: true });
    render(<BrowserCookiesSection />);
    expect(await screen.findByText('no disponible')).toBeTruthy();
  });

  it('separa los sitios por comas, espacios o punto y coma', () => {
    expect(splitDomains(' github.com,notion.so ;  x.com\n')).toEqual(['github.com', 'notion.so', 'x.com']);
  });
});
