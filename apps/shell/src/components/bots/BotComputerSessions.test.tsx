// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { BotComputerSessions } from './BotComputerSessions';

function host(imported: string[]) {
  const pedidos: { url: string; body?: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      pedidos.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith('/v1/browser/cookies')) {
        return new Response(
          JSON.stringify({ locked: false, profiles: [], imported: imported.map((domain) => ({ domain, count: 3, source: 'Chromium', imported_at: '' })) }),
        );
      }
      return new Response(JSON.stringify({ sites: { 'github.com': 3 } }));
    }),
  );
  return { pedidos };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('BotComputerSessions', () => {
  it('lleva sólo los sitios elegidos, con el aviso de que entra como vos', async () => {
    const { pedidos } = host(['github.com', 'notion.so']);
    render(<BotComputerSessions botId="bot_1" botName="Notas" />);
    fireEvent.click(screen.getByRole('button', { name: 'Tus sesiones' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'github.com' }));
    expect(screen.getByText(/Notas va a entrar a estos sitios como vos/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Llevar a su navegador' }));
    expect((await screen.findByRole('status')).textContent).toContain('3 cookies de github.com');
    expect(pedidos.find((p) => p.url.endsWith('/computer/cookies'))?.body).toEqual({ domains: ['github.com'] });
  });

  it('sin nada elegido no se puede mandar', async () => {
    const { pedidos } = host(['github.com']);
    render(<BotComputerSessions botId="bot_1" botName="Notas" />);
    fireEvent.click(screen.getByRole('button', { name: 'Tus sesiones' }));
    await screen.findByRole('checkbox', { name: 'github.com' });
    expect((screen.getByRole('button', { name: 'Llevar a su navegador' }) as HTMLButtonElement).disabled).toBe(true);
    expect(pedidos.some((p) => p.url.endsWith('/computer/cookies'))).toBe(false);
  });

  it('si no trajiste sesiones, dice dónde', async () => {
    host([]);
    render(<BotComputerSessions botId="bot_1" botName="Notas" />);
    fireEvent.click(screen.getByRole('button', { name: 'Tus sesiones' }));
    expect(await screen.findByText(/Conexiones → Navegador/)).toBeTruthy();
  });
});
