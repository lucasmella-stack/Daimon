// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import type { Bot } from '../../app/botsApi';
import { BotMcpPicker } from './BotMcpPicker';

function bot(over: Partial<Bot> = {}): Bot {
  return { id: 'bot_1', name: 'Notas', mail_account: '', mcp_servers: [], ...over } as Bot;
}

function servidor(id: string, connected = true) {
  return { id, label: id === 'notion' ? 'Notion' : id, url: '', what: '', custom: false, connected, waiting: false, tools: [{ name: 'buscar', description: '' }], error: null };
}

function host(servers = [servidor('notion'), servidor('linear'), servidor('sentry', false)], status = 200) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ locked: false, servers }), { status })));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('BotMcpPicker', () => {
  it('ofrece sólo los servicios conectados y suma el elegido', async () => {
    host();
    const onChange = vi.fn(async () => null);
    render(<BotMcpPicker bot={bot({ mcp_servers: ['linear'] })} onChange={onChange} />);
    expect((await screen.findByRole('checkbox', { name: /linear/ })).getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByRole('checkbox', { name: /sentry/ })).toBeNull();
    fireEvent.click(await screen.findByRole('checkbox', { name: /Notion/ }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(['linear', 'notion']));
    // La explicación vive detrás del «?»: la lista queda limpia.
    expect(screen.getByRole('img', { name: 'Lo que lee lo usa solo; lo que escribe te lo propone en la charla, si en Conexiones le diste permiso de escritura.' })).toBeTruthy();
    expect(screen.queryByText(/sólo usa las herramientas que leen/)).toBeNull();
  });

  it('destildar uno lo quita', async () => {
    host();
    const onChange = vi.fn(async () => null);
    render(<BotMcpPicker bot={bot({ mcp_servers: ['notion', 'linear'] })} onChange={onChange} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Notion/ }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(['linear']));
  });

  it('uno habilitado que ya no está conectado se ve para poder quitarlo', async () => {
    host();
    render(<BotMcpPicker bot={bot({ mcp_servers: ['sentry'] })} onChange={vi.fn(async () => null)} />);
    expect(await screen.findByText(/ya no está conectado/)).toBeTruthy();
  });

  it('si el host rechaza, muestra el motivo', async () => {
    host();
    render(<BotMcpPicker bot={bot()} onChange={vi.fn(async () => 'notion no está conectado en el host')} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Notion/ }));
    expect((await screen.findByRole('alert')).textContent).toBe('notion no está conectado en el host');
  });

  it('con un host viejo (sin MCP) no aparece', async () => {
    host([], 404);
    const { container } = render(<BotMcpPicker bot={bot()} onChange={vi.fn(async () => null)} />);
    await waitFor(() => expect(container.innerHTML).toBe(''));
    cleanup();
    host();
    const otro = render(<BotMcpPicker bot={bot({ mcp_servers: undefined })} onChange={vi.fn(async () => null)} />);
    expect(otro.container.innerHTML).toBe('');
  });
});
