// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DControlConnector } from './DControlConnector';

const TOKEN = 'tok-SECRETO-123';

function network(status: { configured: boolean; url: string }, test = { ok: true, role: 'embed', scopes: ['read', 'propose'] } as object) {
  const calls: { url: string; method: string; body?: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body as string | undefined });
      if (url.endsWith('/test')) return Response.json(test);
      if (method === 'PUT') return Response.json({ configured: true, url: JSON.parse(init!.body as string).url });
      return Response.json(status);
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('DControlConnector', () => {
  it('el token es un campo de contraseña sin autocompletar', async () => {
    network({ configured: false, url: '' });
    render(<DControlConnector />);
    const token = (await screen.findByLabelText('Token')) as HTMLInputElement;
    expect(token.type).toBe('password');
    expect(token.autocomplete).toBe('new-password');
  });

  it('guardado nunca muestra el token: sólo "•••• guardado"', async () => {
    network({ configured: true, url: 'https://dc.example' });
    const { container } = render(<DControlConnector />);
    expect(await screen.findByText('•••• guardado')).toBeTruthy();
    expect((screen.getByLabelText('URL') as HTMLInputElement).value).toBe('https://dc.example');
    expect((screen.getByLabelText('Token') as HTMLInputElement).value).toBe('');
    expect(container.innerHTML).not.toContain(TOKEN);
  });

  it('Guardar manda URL y token al host y limpia el campo del token', async () => {
    const calls = network({ configured: false, url: '' });
    const { container } = render(<DControlConnector />);
    fireEvent.change(await screen.findByLabelText('URL'), { target: { value: 'https://dc.example' } });
    fireEvent.change(screen.getByLabelText('Token'), { target: { value: TOKEN } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    await screen.findByText('•••• guardado');
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.url).toMatch(/\/v1\/connectors\/d-control$/);
    expect(JSON.parse(put.body!)).toEqual({ url: 'https://dc.example', token: TOKEN });
    expect((screen.getByLabelText('Token') as HTMLInputElement).value).toBe('');
    expect(container.innerHTML).not.toContain(TOKEN);
  });

  it('al cambiar el origen de la URL pide escribir el token de nuevo y no deja guardar sin él', async () => {
    const calls = network({ configured: true, url: 'https://dc.example' });
    render(<DControlConnector />);
    await screen.findByText('•••• guardado');
    const guardar = screen.getByRole('button', { name: 'Guardar' }) as HTMLButtonElement;

    // Misma origen (otra ruta): se conserva el token.
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://dc.example/base' } });
    expect(screen.queryByText('Escribí el token de nuevo al cambiar la URL')).toBeNull();
    expect(guardar.disabled).toBe(false);

    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://otro.example' } });
    expect(screen.getByText('Escribí el token de nuevo al cambiar la URL')).toBeTruthy();
    expect(guardar.disabled).toBe(true);
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);

    fireEvent.change(screen.getByLabelText('Token'), { target: { value: TOKEN } });
    expect(screen.queryByText('Escribí el token de nuevo al cambiar la URL')).toBeNull();
    expect(guardar.disabled).toBe(false);
  });

  it('Probar conexión muestra Conectado', async () => {
    network({ configured: true, url: 'https://dc.example' });
    render(<DControlConnector />);
    await screen.findByText('•••• guardado');
    fireEvent.click(screen.getByRole('button', { name: 'Probar conexión' }));
    expect(await screen.findByText(/Conectado/)).toBeTruthy();
  });

  it('Probar conexión muestra el error del host', async () => {
    network({ configured: true, url: 'https://dc.example' }, { ok: false, error: 'D-Control rechazó el token: revisa que sea el correcto.' });
    render(<DControlConnector />);
    await screen.findByText('•••• guardado');
    fireEvent.click(screen.getByRole('button', { name: 'Probar conexión' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('rechazó el token'));
  });
});
