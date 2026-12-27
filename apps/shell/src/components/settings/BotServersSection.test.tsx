// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { BotServersSection } from './BotServersSection';

/** Un host falso: la lista, las huellas y agregar/quitar, anotando cada pedido. */
function host({ known = false, failAdd = '' }: { known?: boolean; failAdd?: string } = {}) {
  const servers: { id: string; name: string; address: string }[] = [];
  const pedidos: { url: string; method: string; body?: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      pedidos.push({ url, method, body });
      if (url.endsWith('/v1/bot-servers') && method === 'GET') return new Response(JSON.stringify({ local: true, servers }));
      if (url.endsWith('/v1/bot-servers/fingerprint')) {
        return new Response(JSON.stringify({ address: 'bot@h.com:22', known, fingerprints: known ? [] : ['ED25519 SHA256:abc'] }));
      }
      if (url.endsWith('/v1/bot-servers') && method === 'POST') {
        if (failAdd) return new Response(JSON.stringify({ detail: failAdd }), { status: 400 });
        const nuevo = { id: 'srv_1', name: body.name || 'h.com', address: body.address };
        servers.push(nuevo);
        return new Response(JSON.stringify(nuevo), { status: 201 });
      }
      if (url.endsWith('/srv_1/fingerprint')) return new Response(JSON.stringify({ fingerprints: ['ED25519 SHA256:nueva'] }));
      if (url.endsWith('/srv_1/trust')) return new Response(JSON.stringify(servers[0]));
      if (method === 'DELETE') {
        servers.splice(0, 1);
        return new Response(JSON.stringify({ ok: true }));
      }
      return new Response('{}', { status: 404 });
    }),
  );
  return { pedidos, servers };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function abrir() {
  render(<BotServersSection />);
  fireEvent.click(await screen.findByRole('button', { name: /^Servidores/ }));
}

function escribir(nombre: string, direccion: string) {
  fireEvent.change(screen.getByLabelText('Nombre del servidor'), { target: { value: nombre } });
  fireEvent.change(screen.getByLabelText('Dirección del servidor'), { target: { value: direccion } });
  fireEvent.click(screen.getByRole('button', { name: 'Agregar' }));
}

describe('BotServersSection', () => {
  it('el «+» del título abre la cajita de servidores', async () => {
    host();
    render(<BotServersSection />);
    await screen.findByRole('button', { name: /^Servidores/ });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar un servidor' }));
    expect(screen.getByRole('button', { name: /^Servidores/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('agregar muestra la huella y sólo guarda cuando la confirmás, con esa misma huella', async () => {
    const { pedidos } = host();
    await abrir();
    escribir('Hetzner', 'bot@h.com');
    expect(await screen.findByText('ED25519 SHA256:abc')).toBeTruthy();
    expect(pedidos.some((p) => p.method === 'POST' && p.url.endsWith('/v1/bot-servers'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Son las de mi servidor' }));
    expect((await screen.findByRole('status')).textContent).toContain('Hetzner ya puede tener computadoras');
    const alta = pedidos.find((p) => p.method === 'POST' && p.url.endsWith('/v1/bot-servers'));
    expect(alta?.body).toEqual({ name: 'Hetzner', address: 'bot@h.com:22', fingerprints: ['ED25519 SHA256:abc'] });
    expect(await screen.findByText('bot@h.com:22')).toBeTruthy();
  });

  it('cancelar la huella no agrega nada', async () => {
    const { pedidos } = host();
    await abrir();
    escribir('Hetzner', 'bot@h.com');
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar' }));
    expect(pedidos.some((p) => p.method === 'POST' && p.url.endsWith('/v1/bot-servers'))).toBe(false);
  });

  it('un servidor que ya conocías se agrega sin pedir confirmación', async () => {
    const { pedidos } = host({ known: true });
    await abrir();
    escribir('Casa', 'bot@h.com');
    await screen.findByRole('status');
    expect(pedidos.find((p) => p.method === 'POST' && p.url.endsWith('/v1/bot-servers'))?.body).toEqual({
      name: 'Casa',
      address: 'bot@h.com:22',
      fingerprints: [],
    });
  });

  it('si el servidor no sirve, dice por qué', async () => {
    host({ failAdd: 'En el servidor no está Docker.' });
    await abrir();
    escribir('Hetzner', 'bot@h.com');
    fireEvent.click(await screen.findByRole('button', { name: 'Son las de mi servidor' }));
    expect((await screen.findByRole('alert')).textContent).toBe('En el servidor no está Docker.');
  });

  it('volver a confirmar la huella de uno ya agregado', async () => {
    const { pedidos, servers } = host();
    servers.push({ id: 'srv_1', name: 'Hetzner', address: 'bot@h.com:22' });
    await abrir();
    fireEvent.click(await screen.findByRole('button', { name: 'Huella' }));
    expect(await screen.findByText('ED25519 SHA256:nueva')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Son las de mi servidor' }));
    await waitFor(() => expect(pedidos.find((p) => p.url.endsWith('/srv_1/trust'))?.body).toEqual({ fingerprints: ['ED25519 SHA256:nueva'] }));
  });

  it('quitar pide confirmación', async () => {
    const { pedidos, servers } = host();
    servers.push({ id: 'srv_1', name: 'Hetzner', address: 'bot@h.com:22' });
    await abrir();
    fireEvent.click(await screen.findByRole('button', { name: 'Quitar' }));
    expect(pedidos.some((p) => p.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Sí, quitar' }));
    await waitFor(() => expect(pedidos.some((p) => p.method === 'DELETE')).toBe(true));
  });
});
