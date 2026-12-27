// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';

import { CONNECTOR_GROUPS, CONNECTORS } from '../../app/connectors';
import { useShellChrome } from '../../hooks/useShellChrome';
import { ConnectorsSection } from './ConnectorsSection';

vi.stubGlobal('fetch', vi.fn(async () => Response.json({ configured: false, url: '' })));

afterEach(cleanup);

describe('Conexiones', () => {
  it('pedir un complemento desde el + lo marca sin abrir Ajustes: los complementos viven en Kernel', () => {
    const { result } = renderHook(() => useShellChrome());
    act(() => result.current.openConnector('cloudflare'));
    expect(result.current.connectorFocus).toBe('cloudflare');
    expect(result.current.settingsOpen).toBe(false);
  });

  it('D-Control reemplaza a VPS y Docker, y es el único con formulario real', () => {
    const ids = CONNECTORS.map((c) => c.id);
    expect(ids).toContain('d-control');
    expect(ids).not.toContain('vps');
    expect(ids).not.toContain('docker');
    expect(CONNECTORS.find((c) => c.id === 'd-control')?.what).toBe(
      'D-Control — Servidores y proyectos: estado, incidentes y acciones con aprobación',
    );
  });

  it('cada complemento es una cajita con su estado real, y todas arrancan cerradas', () => {
    render(<ConnectorsSection focus={null} />);
    // Cada cajita lleva además su «?»: acá se cuentan las cajitas.
    const tiles = screen.getAllByRole('button').filter((button) => button.hasAttribute('aria-pressed'));
    expect(tiles).toHaveLength(CONNECTORS.length);
    expect(screen.getAllByRole('button', { name: /^Qué es «/ })).toHaveLength(CONNECTORS.length);
    expect(tiles.every((tile) => tile.getAttribute('aria-pressed') === 'false')).toBe(true);
    expect(tiles.every((tile) => tile.className.includes('deck-block'))).toBe(true);
    const states = screen.getAllByText('sin conectar');
    expect(states).toHaveLength(CONNECTORS.length);
    // Es lo normal: queda para el lector de pantalla y no se repite a la vista en cada cajita.
    for (const state of states) expect(state.closest('.sr-only')).toBeTruthy();
    expect(document.querySelector('[data-engine-panel]')).toBeNull();
  });

  it('van en grupos, cada uno con su título, y ninguna cajita queda afuera', () => {
    render(<ConnectorsSection focus={null} />);
    const porGrupo = CONNECTOR_GROUPS.map((group) => {
      const section = screen.getByRole('region', { name: group.label });
      return section.querySelectorAll('button[aria-pressed]').length;
    });
    expect(porGrupo.every((count) => count > 0)).toBe(true);
    expect(porGrupo.reduce((a, b) => a + b, 0)).toBe(CONNECTORS.length);
    // La documentación abierta va aparte: no pide cuenta.
    const docs = screen.getByRole('region', { name: 'Documentación abierta' });
    expect(docs.textContent).toContain('Context7');
    expect(docs.textContent).toContain('DeepWiki');
    expect(docs.textContent).not.toContain('Notion');
  });

  it('los que no piden cuenta avisan en su «?» que la pregunta sale de la compu', () => {
    render(<ConnectorsSection focus={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Qué es «DeepWiki»' }));
    expect(screen.getByRole('dialog').textContent).toContain('lo que le preguntes sale de tu compu hacia ese servicio');
    fireEvent.click(screen.getByRole('button', { name: 'Qué es «Notion»' }));
    expect(screen.getAllByRole('dialog').at(-1)!.textContent).not.toContain('sale de tu compu');
  });

  it('el «+» de cada título abre «Otro servidor MCP», donde se agrega por su dirección', () => {
    render(<ConnectorsSection focus={null} />);
    const mases = screen.getAllByRole('button', { name: 'Agregar otro servidor MCP' });
    expect(mases).toHaveLength(CONNECTOR_GROUPS.length);
    // El del último grupo abre la cajita aunque viva en el primero.
    fireEvent.click(mases[mases.length - 1]!);
    expect(screen.getByRole('button', { name: /^Otro servidor MCP/ }).getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelectorAll('[data-engine-panel]')).toHaveLength(1);
  });

  it('con una cajita abierta, tocar adentro no la cierra aunque haya otros grupos mirando', () => {
    render(<ConnectorsSection focus="stripe" />);
    const panel = document.querySelector('[data-engine-panel]')!;
    fireEvent.mouseDown(panel);
    expect(screen.getByRole('button', { name: /^Stripe/ }).getAttribute('aria-pressed')).toBe('true');
    // Tocar afuera sí.
    fireEvent.mouseDown(document.body);
    expect(screen.getByRole('button', { name: /^Stripe/ }).getAttribute('aria-pressed')).toBe('false');
  });

  it('el `+` del editor lleva sólo los de siempre: con los 54 el menú no entra', () => {
    const menu = CONNECTORS.filter((c) => c.menu).map((c) => c.id);
    expect(menu).toEqual(['d-control', 'github', 'cloudflare', 'vercel', 'supabase', 'notion', 'linear', 'sentry', 'huggingface', 'canva', 'aws', 'stripe', 'mcp']);
  });

  it('el que se pidió desde el + llega abierto, y no finge que ya se puede conectar', () => {
    render(<ConnectorsSection focus="aws" />);
    expect(screen.getByRole('button', { name: /^AWS(?! Docs)/ }).getAttribute('aria-pressed')).toBe('true');
    const panel = document.querySelector('[data-engine-panel]')!;
    expect(panel.textContent).toContain('Todavía no se conecta desde acá.');
    // Para qué sirve no ocupa la cajita: aparece al tocar el «?» de al lado del nombre.
    expect(panel.textContent).not.toContain('Cuenta de AWS por API');
    fireEvent.click(screen.getByRole('button', { name: 'Qué es «AWS»' }));
    expect(screen.getByRole('dialog').textContent).toContain('Cuenta de AWS por API');
    expect(panel.querySelector('button, input')).toBeNull();
  });

  // 19/11: abierto siempre, eran dos campos y dos botones en medio de una lista de nombres.
  it('el formulario de D-Control va adentro de su cajita, que se abre y se cierra', () => {
    render(<ConnectorsSection focus={null} />);
    expect(screen.queryByRole('button', { name: 'Guardar' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^D-Control/ }));
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeTruthy();
    expect(screen.getByLabelText('Token')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: 'Guardar' })).toBeNull();
  });

  it('abrir otra cajita cierra la que estaba abierta', () => {
    render(<ConnectorsSection focus="d-control" />);
    fireEvent.click(screen.getByRole('button', { name: /^AWS(?! Docs)/ }));
    expect(screen.queryByRole('button', { name: 'Guardar' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Qué es «AWS»' }));
    expect(screen.getByRole('dialog').textContent).toContain('Cuenta de AWS por API');
  });

  it('si se llegó pidiendo D-Control, el formulario ya está abierto', () => {
    render(<ConnectorsSection focus="d-control" />);
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeTruthy();
  });

  it('conectado, la cajita lo dice', async () => {
    vi.mocked(fetch).mockImplementationOnce(async () => Response.json({ configured: true, url: 'https://x' }));
    render(<ConnectorsSection focus={null} />);
    expect(await screen.findByText('conectado')).toBeTruthy();
    expect(screen.getAllByText('sin conectar')).toHaveLength(CONNECTORS.length - 1);
  });
});

describe('Conexiones por token', () => {
  const TOKEN = 'tok-SECRETO-123';

  /** Un host falso con los cuatro complementos por token; `github` arranca como diga `connected`. */
  function host(options: { connected?: boolean; available?: boolean; locked?: boolean; reject?: string } = {}) {
    let connected = options.connected ?? false;
    let locked = options.locked ?? false;
    const calls: { path: string; method: string; body?: string }[] = [];
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const path = new URL(String(url), 'http://localhost').pathname;
      const method = init?.method ?? 'GET';
      calls.push({ path, method, body: init?.body as string | undefined });
      if (path.endsWith('/d-control')) return Response.json({ configured: false, url: '' });
      if (path === '/v1/connectors' && method === 'DELETE') {
        locked = false;
        connected = false;
        return Response.json({ locked: false });
      }
      if (path.endsWith('/github/test')) return Response.json({ ok: true, identity: 'octo' });
      if (path.endsWith('/github') && method === 'PUT') {
        if (options.reject) return Response.json({ detail: options.reject }, { status: 400 });
        connected = true;
        return Response.json({ connected: true, connected_at: 'ahora', identity: 'octo' });
      }
      if (path.endsWith('/github') && method === 'DELETE') {
        connected = false;
        return Response.json({ connected: false });
      }
      return Response.json({
        available: options.available ?? true,
        locked,
        connectors: {
          github: { connected: connected && !locked, connected_at: null },
          cloudflare: { connected: false, connected_at: null },
          vercel: { connected: false, connected_at: null },
          supabase: { connected: false, connected_at: null },
        },
      });
    });
    return calls;
  }

  afterEach(() => {
    vi.mocked(fetch).mockImplementation(async () => Response.json({ configured: false, url: '' }));
  });

  it('pide el token en un campo de contraseña, dice dónde se crea y lo manda una sola vez', async () => {
    const calls = host();
    const { container } = render(<ConnectorsSection focus="github" />);
    const field = (await screen.findByLabelText('Token')) as HTMLInputElement;
    expect(field.type).toBe('password');
    expect(field.autocomplete).toBe('new-password');
    expect((screen.getByLabelText('Dónde se crea el token de GitHub') as HTMLAnchorElement).getAttribute('href')).toBe(
      'https://github.com/settings/personal-access-tokens',
    );
    expect((screen.getByRole('button', { name: 'Conectar' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(field, { target: { value: `  ${TOKEN} ` } });
    fireEvent.click(screen.getByRole('button', { name: 'Conectar' }));

    expect((await screen.findByRole('status')).textContent).toContain('Conectado: octo');
    const puts = calls.filter((call) => call.method === 'PUT');
    expect(puts).toHaveLength(1);
    expect(puts[0]!.path).toBe('/v1/connectors/github');
    expect(JSON.parse(puts[0]!.body!)).toEqual({ token: TOKEN });
    // Conectado, la cajita lo dice y el token ya no está en ningún lado de la pantalla.
    expect(await screen.findByText('conectado')).toBeTruthy();
    expect(screen.queryByLabelText('Token')).toBeNull();
    expect(container.innerHTML).not.toContain(TOKEN);
  });

  it('si el servicio rechaza el token, lo dice, vacía el campo y sigue sin conectar', async () => {
    host({ reject: 'GitHub rechazó el token: revisá que esté completo y que no haya vencido.' });
    render(<ConnectorsSection focus="github" />);
    const field = (await screen.findByLabelText('Token')) as HTMLInputElement;
    fireEvent.change(field, { target: { value: TOKEN } });
    fireEvent.click(screen.getByRole('button', { name: 'Conectar' }));

    expect((await screen.findByRole('alert')).textContent).toContain('GitHub rechazó el token');
    expect((screen.getByLabelText('Token') as HTMLInputElement).value).toBe('');
    expect(screen.queryByText('conectado')).toBeNull();
  });

  it('conectado: se puede probar, y desconectar pide confirmar y avisa que el token sigue en el servicio', async () => {
    const calls = host({ connected: true });
    render(<ConnectorsSection focus="github" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Probar conexión' }));
    expect((await screen.findByRole('status')).textContent).toContain('Conectado: octo');
    expect(screen.getByText(/todavía ninguna herramienta de Daimon lo usa/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Desconectar' }));
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Desconectar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sí, desconectar' }));
    expect((await screen.findByRole('status')).textContent).toContain('En GitHub sigue existiendo');
    expect(calls.filter((call) => call.method === 'DELETE').map((call) => call.path)).toEqual(['/v1/connectors/github']);
    expect(await screen.findByLabelText('Token')).toBeTruthy();
    expect(screen.queryByText('conectado')).toBeNull();
  });

  it('sin la dependencia del host no ofrece el formulario', async () => {
    host({ available: false });
    render(<ConnectorsSection focus="github" />);
    expect(await screen.findByText(/le falta una dependencia/)).toBeTruthy();
    expect(screen.queryByLabelText('Token')).toBeNull();
  });

  it('con los tokens ilegibles sólo ofrece empezar de nuevo, con confirmación', async () => {
    const calls = host({ connected: true, locked: true });
    render(<ConnectorsSection focus="github" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Empezar de nuevo' }));
    expect(screen.queryByLabelText('Token')).toBeNull();
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Sí, borrar' }));
    expect(await screen.findByLabelText('Token')).toBeTruthy();
    expect(calls.filter((call) => call.method === 'DELETE').map((call) => call.path)).toEqual(['/v1/connectors']);
  });

  it('con un host que no tiene estas rutas, no se rompe y lo dice', async () => {
    render(<ConnectorsSection focus="vercel" />);
    expect(await screen.findByText('No se pudo leer el estado desde el host.')).toBeTruthy();
    expect(screen.queryByLabelText('Token')).toBeNull();
  });
});
