// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { BotComputerSnapshots } from './BotComputerSnapshots';

function host() {
  const snapshots = [{ id: '20261126-104315', created_at: '2026-11-26T10:43:15+00:00', size: 2_500_000 }];
  const pedidos: { url: string; method: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      pedidos.push({ url, method });
      if (method === 'GET') return new Response(JSON.stringify({ snapshots }));
      if (url.endsWith('/restore')) return new Response(JSON.stringify({ exists: true, state: 'arrancando' }));
      if (method === 'DELETE') {
        snapshots.splice(0, 1);
        return new Response(JSON.stringify({ ok: true }));
      }
      const nueva = { id: '20261126-110000', created_at: '2026-11-26T11:00:00+00:00', size: 30_000 };
      snapshots.unshift(nueva);
      return new Response(JSON.stringify(nueva), { status: 201 });
    }),
  );
  return { pedidos };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function abrir(onRestored = vi.fn()) {
  render(<BotComputerSnapshots botId="bot_1" onRestored={onRestored} />);
  fireEvent.click(screen.getByRole('button', { name: /Copias/ }));
  await screen.findByText('2,4 MB');
  return onRestored;
}

describe('BotComputerSnapshots', () => {
  it('guardar una copia la suma a la lista', async () => {
    const { pedidos } = host();
    await abrir();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar una copia' }));
    expect((await screen.findByRole('status')).textContent).toBe('Copia guardada.');
    expect(await screen.findByText('29 KB')).toBeTruthy();
    expect(pedidos.some((p) => p.method === 'POST' && p.url.endsWith('/snapshots'))).toBe(true);
  });

  it('volver a una copia pide confirmación y avisa al panel', async () => {
    const { pedidos } = host();
    const onRestored = await abrir();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a esta' }));
    expect(screen.getByText('Lo que cambió después se pierde.')).toBeTruthy();
    expect(pedidos.some((p) => p.url.endsWith('/restore'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Sí, volver' }));
    await waitFor(() => expect(onRestored).toHaveBeenCalled());
    expect(pedidos.some((p) => p.url.endsWith('/snapshots/20261126-104315/restore'))).toBe(true);
  });

  it('borrar una copia', async () => {
    const { pedidos } = host();
    await abrir();
    fireEvent.click(screen.getByRole('button', { name: 'Borrar' }));
    await waitFor(() => expect(pedidos.some((p) => p.method === 'DELETE')).toBe(true));
    await waitFor(() => expect(screen.queryByText('2,4 MB')).toBeNull());
  });
});
