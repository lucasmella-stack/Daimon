// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { ConnectorsSection } from './ConnectorsSection';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth?state=s';

type Row = Record<string, unknown> & { id: string };

function fila(id: string, over: Record<string, unknown> = {}): Row {
  return {
    id,
    label: id === 'youtube' ? 'YouTube' : id,
    url: 'https://www.googleapis.com/youtube/v3',
    what: '',
    custom: false,
    connected: false,
    waiting: false,
    tools: [{ name: 'buscar_videos', description: '', reads: true }],
    error: null,
    permission: 'lectura',
    accounts: id === 'youtube' || id.startsWith('youtube--'),
    ...over,
  };
}

/** Un host falso con YouTube y Notion; «otra cuenta» crea youtube--nueva. */
function host(inicial: Row[]) {
  let servers = inicial;
  const calls: { path: string; method: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url, 'http://localhost').pathname;
      const method = init?.method ?? 'GET';
      calls.push({ path, method });
      if (path === '/v1/mcp/servers' && method === 'GET') return Response.json({ locked: false, servers });
      if (path === '/v1/mcp/servers/youtube/accounts' && method === 'POST') {
        servers = [...servers, fila('youtube--nueva', { label: 'YouTube · otra cuenta', account_of: 'youtube', tools: [] })];
        return Response.json({ id: 'youtube--nueva' });
      }
      if (path.endsWith('/connect')) return Response.json({ status: 'waiting', auth_url: AUTH_URL, opened: true });
      if (method === 'DELETE') {
        servers = servers.filter((s) => !path.endsWith(`/${s.id}`));
        return Response.json({ ok: true });
      }
      if (path === '/v1/connectors') return Response.json({ available: true, locked: false, connectors: {} });
      return Response.json({ configured: false, url: '' });
    }),
  );
  return { calls };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Varias cuentas de Google en una conexión', () => {
  // «un bot de YouTube que lo pueda conectar a la cuenta de Daimon, que tiene otro email».
  it('cada cuenta se ve con su nombre, y la cajita está conectada si alguna lo está', async () => {
    host([
      fila('youtube', { account: 'Lucas' }),
      fila('youtube--d1', { label: 'YouTube · Canal Daimon', account: 'Canal Daimon', account_of: 'youtube', connected: true }),
      fila('notion', { accounts: false }),
    ]);
    render(<ConnectorsSection focus="youtube" />);
    expect(await screen.findByText('Canal Daimon')).toBeTruthy();
    expect(screen.getByText('Lucas')).toBeTruthy();
    // La principal está sin conectar: la cajita dice «conectado» por la otra cuenta.
    expect(screen.getAllByText('conectado').length).toBe(1);
  });

  it('«Agregar otra cuenta» crea la conexión y abre su inicio de sesión de una', async () => {
    const h = host([fila('youtube', { connected: true, account: 'Lucas' })]);
    render(<ConnectorsSection focus="youtube" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Agregar otra cuenta' }));
    const enlace = (await screen.findByLabelText('Dirección para autorizar')) as HTMLInputElement;
    expect(enlace.value).toBe(AUTH_URL);
    expect(h.calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual([
      '/v1/mcp/servers/youtube/accounts',
      '/v1/mcp/servers/youtube--nueva/connect',
    ]);
  });

  it('una cuenta sin conectar se puede quitar', async () => {
    const h = host([fila('youtube', { connected: true }), fila('youtube--d1', { label: 'YouTube · otra cuenta', account_of: 'youtube' })]);
    render(<ConnectorsSection focus="youtube" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Quitar esta cuenta' }));
    await waitFor(() => expect(h.calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/v1/mcp/servers/youtube--d1']));
  });

  it('con «Leer y escribir» y un acceso que sólo lee, pide actualizar', async () => {
    host([fila('youtube', { connected: true, permission: 'escritura', needs_reconnect: true })]);
    render(<ConnectorsSection focus="youtube" />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Actualizar/);
  });

  it('un servicio que no es de Google no ofrece otra cuenta', async () => {
    host([fila('notion', { accounts: false, connected: true })]);
    render(<ConnectorsSection focus="notion" />);
    await screen.findByText(/1 herramienta|Corren sin preguntar/);
    expect(screen.queryByRole('button', { name: 'Agregar otra cuenta' })).toBeNull();
  });
});
