// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const backendHost = vi.hoisted(() => ({ value: '' }));
vi.mock('../../app/remote', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../app/remote')>()),
  getBackendHost: () => backendHost.value,
}));

import { DControlFrame } from './DControlFrame';

const GATE = 'http://127.0.0.1:8184/';

/** El host de Daimon (estado y prueba del conector) y la puerta (no-cors) contestan según la URL. */
function fakeNetwork(opts: { configured?: boolean; test?: { ok: boolean; error?: string }; gateDown?: boolean }) {
  const { configured = true, test = { ok: true }, gateDown = false } = opts;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === GATE) {
      if (gateDown) throw new TypeError('Failed to fetch');
      return new Response(null);
    }
    if (url.endsWith('/v1/connectors/d-control/test') && init?.method === 'POST') {
      return Response.json(test);
    }
    if (url.endsWith('/v1/connectors/d-control')) {
      return Response.json({ configured, url: configured ? 'https://dc.example' : '' });
    }
    throw new Error(`url inesperada ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('DControlFrame', () => {
  beforeEach(() => {
    backendHost.value = '';
    document.documentElement.dataset.theme = 'dark';
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('sin conector pide conectarlo en Ajustes y lleva allí', async () => {
    fakeNetwork({ configured: false });
    const onOpenSettings = vi.fn();
    render(<DControlFrame onOpenSettings={onOpenSettings} />);

    expect(await screen.findByText('Conecta D-Control en Ajustes')).toBeTruthy();
    expect(screen.queryByTitle('D-Control')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Abrir Ajustes/ }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it('con el conector listo muestra la web real desde la puerta, con el tema de Daimon en la URL', async () => {
    fakeNetwork({});
    document.documentElement.dataset.theme = 'auro-dark';
    render(<DControlFrame onOpenSettings={() => {}} />);

    const frame = await screen.findByTitle('D-Control');
    expect(frame.getAttribute('src')).toBe('http://127.0.0.1:8184/?theme=auro-dark');
    const sandbox = frame.getAttribute('sandbox') ?? '';
    expect(sandbox).toContain('allow-scripts');
    expect(sandbox).not.toContain('allow-top-navigation');
    expect(sandbox).not.toContain('allow-popups-to-escape-sandbox');
  });

  it('con D-Control caído lo avisa y deja reintentar', async () => {
    const fetchMock = fakeNetwork({ test: { ok: false, error: 'No se pudo conectar con D-Control: revisa la URL.' } });
    render(<DControlFrame onOpenSettings={() => {}} />);

    expect(await screen.findByText(/No se pudo conectar con D-Control/)).toBeTruthy();
    expect(screen.queryByTitle('D-Control')).toBeNull();

    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === GATE) return new Response(null);
      if (init?.method === 'POST') return Response.json({ ok: true });
      return Response.json({ configured: true, url: 'https://dc.example' });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByTitle('D-Control')).toBeTruthy();
  });

  it('si la puerta local no contesta lo dice y deja reintentar', async () => {
    fakeNetwork({ gateDown: true });
    render(<DControlFrame onOpenSettings={() => {}} />);
    expect(await screen.findByText(/el host de Daimon no responde/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
  });

  it('el tema viaja por mensaje sólo al origen de la puerta, sin recargar', async () => {
    fakeNetwork({});
    render(<DControlFrame onOpenSettings={() => {}} />);
    const frame = (await screen.findByTitle('D-Control')) as HTMLIFrameElement;
    const post = vi.spyOn(frame.contentWindow as Window, 'postMessage');

    document.documentElement.dataset.theme = 'monokai-light';

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith({ type: 'daimon-theme', theme: 'monokai-light' }, 'http://127.0.0.1:8184'),
    );
    for (const call of post.mock.calls) expect(call[1]).toBe('http://127.0.0.1:8184');
    expect(frame.getAttribute('src')).toBe('http://127.0.0.1:8184/?theme=dark');
  });

  it('desde otro dispositivo no intenta abrir el loopback de ese dispositivo', async () => {
    const fetchMock = fakeNetwork({});
    backendHost.value = 'pc.tailnet.ts.net';
    render(<DControlFrame onOpenSettings={() => {}} />);
    expect(await screen.findByText(/sólo se abre en la PC/)).toBeTruthy();
    expect(screen.queryByTitle('D-Control')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
