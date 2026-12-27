// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { BotComputerVault } from './BotComputerVault';

type Entrada = { id: string; name: string; site: string; user: string };

/** Un host falso con la bóveda: guarda en memoria y anota cada pedido. */
function host(inicial: Entrada[] = [], rechazo: string | null = null, noBorra = false) {
  const entradas = [...inicial];
  const pedidos: { url: string; method: string; body?: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      pedidos.push({ url, method, body: init.body as string | undefined });
      if (method === 'POST') {
        if (rechazo) return new Response(JSON.stringify({ detail: rechazo }), { status: 400 });
        const { name, site, user } = JSON.parse(String(init.body));
        const nueva = { id: `e${entradas.length + 1}`, name, site, user };
        entradas.push(nueva);
        return new Response(JSON.stringify(nueva), { status: 201 });
      }
      if (method === 'PATCH') {
        const { name, site, user } = JSON.parse(String(init.body));
        const cambiada = { id: url.split('/').pop()!, name, site, user };
        entradas.splice(entradas.findIndex((e) => e.id === cambiada.id), 1, cambiada);
        return new Response(JSON.stringify(cambiada));
      }
      if (method === 'DELETE') {
        if (noBorra) return new Response(JSON.stringify({ detail: 'No se pudo borrar.' }), { status: 500 });
        entradas.splice(entradas.findIndex((e) => url.endsWith(`/${e.id}`)), 1);
        return new Response(JSON.stringify({ ok: true }));
      }
      return new Response(JSON.stringify({ entries: entradas }));
    }),
  );
  return { entradas, pedidos };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const abrir = async () => {
  render(<BotComputerVault botId="bot_1" botName="Notas" />);
  fireEvent.click(screen.getByRole('button', { name: /Bóveda/ }));
};

describe('BotComputerVault', () => {
  it('lista sólo el nombre, y se borra una entrada', async () => {
    const { pedidos } = host([{ id: 'e1', name: 'GitHub', site: 'github.com', user: 'lucas' }]);
    await abrir();
    expect(await screen.findByText('GitHub')).toBeTruthy();
    expect(screen.queryByText(/github\.com/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Borrar GitHub' }));
    await waitFor(() => expect(screen.queryByText('GitHub')).toBeNull());
    expect(pedidos.some((p) => p.method === 'DELETE' && p.url.endsWith('/vault/e1'))).toBe(true);
  });

  it('se edita sin volver a escribir la clave, salvo que cambie el sitio', async () => {
    const { pedidos } = host([{ id: 'e1', name: 'GitHub', site: 'github.com', user: 'lucas' }]);
    await abrir();
    fireEvent.click(await screen.findByRole('button', { name: 'Editar GitHub' }));
    const guardar = screen.getByRole('button', { name: 'Guardar' }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText('Sitio'), { target: { value: 'gitlab.com' } });
    expect(guardar.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Sitio'), { target: { value: 'github.com' } });
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Git' } });
    fireEvent.click(guardar);
    expect(await screen.findByText('Git')).toBeTruthy();
    const cambio = pedidos.find((p) => p.method === 'PATCH');
    expect(cambio?.url.endsWith('/vault/e1')).toBe(true);
    expect(JSON.parse(String(cambio?.body))).toEqual({ name: 'Git', site: 'github.com', user: 'lucas', secret: '' });
    expect(screen.queryByRole('button', { name: 'Cancelar' })).toBeNull();
    expect(pedidos.some((p) => p.method === 'POST')).toBe(false);
  });

  it('guarda una clave nueva y el campo queda oculto y vacío después', async () => {
    const { pedidos } = host();
    await abrir();
    fireEvent.change(await screen.findByLabelText('Nombre'), { target: { value: 'GitHub' } });
    fireEvent.change(screen.getByLabelText('Sitio'), { target: { value: 'github.com' } });
    fireEvent.change(screen.getByLabelText('Usuario'), { target: { value: 'lucas' } });
    const clave = screen.getByLabelText('Clave') as HTMLInputElement;
    expect(clave.type).toBe('password');
    expect(clave.autocomplete).toBe('new-password');
    fireEvent.change(clave, { target: { value: 'secreta-123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText('GitHub')).toBeTruthy();
    const guardar = pedidos.find((p) => p.method === 'POST');
    expect(JSON.parse(String(guardar?.body))).toEqual({ name: 'GitHub', site: 'github.com', user: 'lucas', secret: 'secreta-123' });
    expect(clave.value).toBe('');
  });

  it('si el host no la borra, la entrada sigue en la lista y se dice', async () => {
    host([{ id: 'e1', name: 'GitHub', site: 'github.com', user: 'lucas' }], null, true);
    await abrir();
    fireEvent.click(await screen.findByRole('button', { name: 'Borrar GitHub' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('GitHub')).toBeTruthy();
  });

  it('vacía lo dice, y al reabrir no queda un error viejo', async () => {
    let falla = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        falla
          ? new Response(JSON.stringify({ detail: 'Se cayó el host.' }), { status: 500 })
          : new Response(JSON.stringify({ entries: [] })),
      ),
    );
    await abrir();
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Bóveda/ }));
    falla = false;
    fireEvent.click(screen.getByRole('button', { name: /Bóveda/ }));
    expect(await screen.findByText('Todavía no hay claves.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('si el host no la guarda, muestra el motivo', async () => {
    host([], 'Trade Republic no entra a la bóveda: esa cuenta la manejás vos, a mano.');
    await abrir();
    fireEvent.change(await screen.findByLabelText('Nombre'), { target: { value: 'TR' } });
    fireEvent.change(screen.getByLabelText('Sitio'), { target: { value: 'traderepublic.com' } });
    fireEvent.change(screen.getByLabelText('Clave'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Trade Republic');
  });
});
