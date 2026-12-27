// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const backendHost = vi.hoisted(() => ({ value: '' }));
vi.mock('../../app/remote', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../app/remote')>()),
  getBackendHost: () => backendHost.value,
}));

import { MisMemFrame } from './MisMemFrame';

describe('MisMemFrame', () => {
  beforeEach(() => {
    backendHost.value = '';
    document.documentElement.dataset.theme = 'dark';
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('muestra la interfaz real de misMEM desde la puerta local, sin poder navegar la app', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null));
    vi.stubGlobal('fetch', fetchMock);

    render(<MisMemFrame />);

    const frame = await screen.findByTitle('misMEM');
    expect(frame.getAttribute('src')).toBe('http://127.0.0.1:8183/viewer/?theme=dark');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ mode: 'no-cors' });
  });

  it('abre con el tema de Daimon y le avisa los cambios sin recargar', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null)));
    document.documentElement.dataset.theme = 'monokai-light';

    render(<MisMemFrame />);

    const frame = (await screen.findByTitle('misMEM')) as HTMLIFrameElement;
    expect(frame.getAttribute('src')).toBe('http://127.0.0.1:8183/viewer/?theme=light');
    const post = vi.spyOn(frame.contentWindow as Window, 'postMessage');

    document.documentElement.dataset.theme = 'auro-dark';

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith({ type: 'daimon-theme', theme: 'dark' }, 'http://127.0.0.1:8183'),
    );
    expect(frame.getAttribute('src')).toBe('http://127.0.0.1:8183/viewer/?theme=light');
    delete document.documentElement.dataset.theme;
  });

  it('si la puerta no responde lo dice y deja reintentar', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(new Response(null));
    vi.stubGlobal('fetch', fetchMock);

    render(<MisMemFrame />);

    fireEvent.click(await screen.findByRole('button', { name: 'Reintentar' }));

    expect(await screen.findByTitle('misMEM')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('desde otro dispositivo no intenta abrir el loopback de ese dispositivo', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    backendHost.value = 'pc.tailnet.ts.net';

    render(<MisMemFrame />);

    expect(await screen.findByText(/sólo se abre en la PC/)).toBeTruthy();
    expect(screen.queryByTitle('misMEM')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
