// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const loadCookies = vi.hoisted(() => vi.fn(async (_domains: string[]): Promise<number | null> => 3));
vi.mock('../../app/embeddedBrowser', () => ({ embeddedBrowser: { loadCookies } }));

import { BrowserCookiesDialog } from './BrowserCookiesDialog';

function host(imported: { domain: string; count: number }[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? Response.json({ imported, unreadable: 0 })
        : Response.json({ locked: false, profiles: [{ id: 'f', browser: 'Firefox', profile: 'd', label: 'Firefox · d' }], imported: [] }),
    ),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('BrowserCookiesDialog', () => {
  it('propone el sitio abierto, y sólo lo que trajo sesión pasa a la página, que se recarga', async () => {
    host([{ domain: 'github.com', count: 2 }, { domain: 'notion.so', count: 0 }]);
    const onLoaded = vi.fn();
    render(<BrowserCookiesDialog open url="https://www.github.com/x" onClose={() => {}} onLoaded={onLoaded} />);
    expect(((await screen.findByLabelText('Sitios')) as HTMLInputElement).value).toBe('github.com');
    fireEvent.click(screen.getByRole('button', { name: 'Importar' }));
    expect(await screen.findByText('Listo: github.com. Sin sesión en: notion.so.')).toBeTruthy();
    expect(loadCookies).toHaveBeenCalledWith(['github.com']);
    expect(onLoaded).toHaveBeenCalledTimes(1);
  });

  it('sin sesión en ese navegador no toca la página', async () => {
    host([{ domain: 'github.com', count: 0 }]);
    const onLoaded = vi.fn();
    render(<BrowserCookiesDialog open url="https://github.com/" onClose={() => {}} onLoaded={onLoaded} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Importar' }));
    expect(await screen.findByText(/No había sesión/)).toBeTruthy();
    expect(loadCookies).not.toHaveBeenCalled();
    expect(onLoaded).not.toHaveBeenCalled();
  });

  it('si el lado nativo no pudo pasarlas, lo dice; y en localhost no propone un sitio', async () => {
    host([{ domain: 'github.com', count: 2 }]);
    loadCookies.mockRejectedValueOnce('Este host todavía no pasa las sesiones al Navegador');
    render(<BrowserCookiesDialog open url="http://localhost:5173/" onClose={() => {}} onLoaded={() => {}} />);
    const sites = (await screen.findByLabelText('Sitios')) as HTMLInputElement;
    expect(sites.value).toBe('');
    fireEvent.change(sites, { target: { value: 'github.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Importar' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/todavía no pasa/));
  });
});
