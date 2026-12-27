// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { ConnectorsSection } from './ConnectorsSection';

type Server = {
  id: string;
  label: string;
  url: string;
  what: string;
  custom: boolean;
  connected: boolean;
  waiting: boolean;
  tools: { name: string; description: string; reads?: boolean; trusted?: boolean }[];
  error: string | null;
  permission?: 'lectura' | 'escritura';
};

const AUTH_URL = 'https://mcp.notion.com/authorize?client_id=x&state=s';

function catalogo(over: Partial<Record<string, Partial<Server>>> = {}): Server[] {
  return ['notion', 'linear', 'cloudflare', 'vercel', 'supabase', 'sentry', 'huggingface', 'canva'].map((id) => ({
    id,
    label: id,
    url: `https://mcp.${id}.test/mcp`,
    what: '',
    custom: false,
    connected: false,
    waiting: false,
    tools: [],
    error: null,
    ...over[id],
  }));
}

/** Un host falso: Notion pide autorizar; después de `autorizar()` queda conectado. */
function host(options: { inicial?: Server[]; propios?: Server[] } = {}) {
  let servers = options.inicial ?? catalogo();
  let propios = options.propios ?? [];
  const calls: { path: string; method: string; body?: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url, 'http://localhost').pathname;
      const method = init?.method ?? 'GET';
      calls.push({ path, method, body: init?.body as string | undefined });
      if (path === '/v1/mcp/servers' && method === 'GET') return Response.json({ locked: false, servers: [...servers, ...propios] });
      if (path === '/v1/mcp/servers' && method === 'POST') {
        const { url: direccion, label } = JSON.parse(init!.body as string);
        propios = [...propios, { id: 'srv-1', label, url: direccion, what: '', custom: true, connected: false, waiting: false, tools: [], error: null }];
        return Response.json({ id: 'srv-1' });
      }
      if (path.endsWith('/permission') && method === 'PUT') {
        const { permission } = JSON.parse(init!.body as string);
        servers = servers.map((s) => (path.includes(`/${s.id}/`) ? { ...s, permission } : s));
        return Response.json({ permission });
      }
      if (path.endsWith('/trusted') && method === 'PUT') {
        const { tool, trusted } = JSON.parse(init!.body as string);
        servers = servers.map((s) =>
          path.includes(`/${s.id}/`) ? { ...s, tools: s.tools.map((t) => (t.name === tool ? { ...t, trusted } : t)) } : s,
        );
        const server = servers.find((s) => path.includes(`/${s.id}/`));
        return Response.json({ trusted: server?.tools.filter((t) => t.trusted).map((t) => t.name) ?? [] });
      }
      if (path.endsWith('/github/connect'))
        return Response.json({ status: 'waiting', auth_url: 'https://github.com/login/device', user_code: 'ABCD-1234', opened: true });
      if (path.endsWith('/connect')) return Response.json({ status: 'waiting', auth_url: AUTH_URL, opened: true });
      if (method === 'DELETE') {
        servers = servers.map((s) => (path.endsWith(`/${s.id}`) ? { ...s, connected: false, tools: [] } : s));
        return Response.json({ ok: true });
      }
      if (path === '/v1/connectors') return Response.json({ available: true, locked: false, connectors: {} });
      return Response.json({ configured: false, url: '' });
    }),
  );
  return {
    calls,
    autorizar() {
      servers = servers.map((s) => (s.id === 'notion' ? { ...s, connected: true, tools: [{ name: 'buscar', description: '' }, { name: 'crear_pagina', description: '' }] } : s));
    },
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Servidores MCP en Conexiones', () => {
  it('conectar abre la autorización, espera y al volver muestra las herramientas', async () => {
    const h = host();
    render(<ConnectorsSection focus="notion" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Conectar' }));
    const enlace = (await screen.findByLabelText('Dirección para autorizar')) as HTMLInputElement;
    expect(enlace.value).toBe(AUTH_URL);
    expect(h.calls.filter((c) => c.path.endsWith('/connect')).map((c) => c.path)).toEqual(['/v1/mcp/servers/notion/connect']);

    h.autorizar();
    // El sondeo relee el estado solo, sin que la persona toque nada.
    expect(await screen.findByText(/2 herramientas: buscar, crear_pagina/, undefined, { timeout: 12000 })).toBeTruthy();
    expect(screen.queryByLabelText('Dirección para autorizar')).toBeNull();
    expect((await screen.findByRole('status')).textContent).toBe('Conectado.');
    // Con margen: el sondeo es de tiempo real y con la máquina cargada pasaba los 5 s (9/12).
  }, 15000);

  it('conectado, la cajita lo dice y desconectar pide confirmar', async () => {
    const h = host({ inicial: catalogo({ linear: { connected: true, tools: [{ name: 'issues', description: '' }] } }) });
    render(<ConnectorsSection focus="linear" />);
    expect(await screen.findByText('1 herramienta: issues')).toBeTruthy();
    expect(screen.getAllByText('conectado').length).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: 'Desconectar' }));
    expect(h.calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Sí, desconectar' }));
    await waitFor(() => expect(h.calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/v1/mcp/servers/linear']));
    expect((await screen.findByRole('status')).textContent).toContain('El permiso sigue en linear');
  });

  // «que esté un dropdown de sólo lectura, escritura, que se pueda elegir».
  it('conectado, el permiso se elige en la cajita y se guarda en el host', async () => {
    const h = host({ inicial: catalogo({ linear: { connected: true, permission: 'lectura', tools: [{ name: 'issues', description: '' }] } }) });
    render(<ConnectorsSection focus="linear" />);
    const permiso = await screen.findByRole('button', { name: /Permiso de linear/ });
    expect(permiso.textContent).toContain('Sólo leer');
    fireEvent.click(permiso);
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Sólo leer', 'Leer y escribir']);
    fireEvent.click(screen.getByRole('option', { name: 'Leer y escribir' }));
    await waitFor(() =>
      expect(h.calls.filter((c) => c.method === 'PUT').map((c) => [c.path, c.body])).toEqual([
        ['/v1/mcp/servers/linear/permission', JSON.stringify({ permission: 'escritura' })],
      ]),
    );
    await waitFor(() => expect(screen.getByRole('button', { name: /Permiso de linear/ }).textContent).toContain('Leer y escribir'));
  });

  it('el «?» del permiso explica que nada que escriba corre solo', async () => {
    host({ inicial: catalogo({ linear: { connected: true, permission: 'lectura' } }) });
    render(<ConnectorsSection focus="linear" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Qué es «Permiso»' }));
    expect(screen.getByRole('dialog', { name: 'Permiso' }).textContent).toContain('ninguna de esas corre sola');
  });

  // Lucas, 12/12: corre sin preguntar sólo lo que él prende, con un switch por herramienta.
  const LINEAR = {
    connected: true,
    permission: 'lectura' as const,
    tools: [
      { name: 'buscar', description: 'Busca.', reads: true, trusted: false },
      { name: 'leer_issue', description: 'Lee.', reads: true, trusted: true },
      { name: 'crear_issue', description: 'Crea.', reads: false, trusted: false },
    ],
  };

  it('cada lectura tiene su switch y las que cambian cosas no', async () => {
    host({ inicial: catalogo({ linear: LINEAR }) });
    render(<ConnectorsSection focus="linear" />);
    const buscar = await screen.findByRole('switch', { name: 'buscar corre sin preguntar' });
    expect(buscar.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('switch', { name: 'leer_issue corre sin preguntar' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByRole('switch', { name: /crear_issue/ })).toBeNull();
    // Va en el «?», no escrito debajo de la lista.
    expect(screen.queryByText(/1 cambia cosas/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Qué es «Corren sin preguntar»' }));
    expect(screen.getByRole('dialog', { name: 'Corren sin preguntar' }).textContent).toContain('1 cambia cosas: siempre se te propone.');
  });

  it('prender el switch lo guarda en el host y queda prendido', async () => {
    const h = host({ inicial: catalogo({ linear: LINEAR }) });
    render(<ConnectorsSection focus="linear" />);
    fireEvent.click(await screen.findByRole('switch', { name: 'buscar corre sin preguntar' }));
    await waitFor(() =>
      expect(h.calls.filter((c) => c.method === 'PUT').map((c) => [c.path, c.body])).toEqual([
        ['/v1/mcp/servers/linear/trusted', JSON.stringify({ tool: 'buscar', trusted: true })],
      ]),
    );
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'buscar corre sin preguntar' }).getAttribute('aria-checked')).toBe('true'),
    );
  });

  it('si el host no acepta el switch, se dice y queda apagado', async () => {
    host({ inicial: catalogo({ linear: LINEAR }) });
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) =>
      init?.method === 'PUT' ? Response.json({ detail: '«buscar» cambia cosas: siempre se te propone antes de correr.' }, { status: 400 }) : real(url, init),
    ));
    render(<ConnectorsSection focus="linear" />);
    fireEvent.click(await screen.findByRole('switch', { name: 'buscar corre sin preguntar' }));
    expect((await screen.findByRole('alert')).textContent).toContain('cambia cosas');
    expect(screen.getByRole('switch', { name: 'buscar corre sin preguntar' }).getAttribute('aria-checked')).toBe('false');
  });

  it('un host anterior, que no dice cuáles leen, no muestra switches', async () => {
    host({ inicial: catalogo({ linear: { connected: true, permission: 'lectura', tools: [{ name: 'buscar', description: '' }] } }) });
    render(<ConnectorsSection focus="linear" />);
    await screen.findByRole('button', { name: 'Desconectar' });
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('con un host que no manda el permiso no se ofrece cambiarlo, y sin conectar tampoco', async () => {
    host({ inicial: catalogo({ linear: { connected: true }, notion: { permission: 'lectura' } }) });
    const { unmount } = render(<ConnectorsSection focus="linear" />);
    await screen.findByRole('button', { name: 'Desconectar' });
    expect(screen.queryByRole('button', { name: /Permiso de/ })).toBeNull();
    unmount();
    render(<ConnectorsSection focus="notion" />);
    await screen.findByRole('button', { name: 'Conectar' });
    expect(screen.queryByRole('button', { name: /Permiso de/ })).toBeNull();
  });

  it('si el host no acepta el cambio, se dice y el permiso queda como estaba', async () => {
    host({ inicial: catalogo({ linear: { connected: true, permission: 'lectura' } }) });
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) =>
      init?.method === 'PUT' ? Response.json({ detail: 'Primero hay que conectar el servicio.' }, { status: 400 }) : real(url, init),
    ));
    render(<ConnectorsSection focus="linear" />);
    fireEvent.click(await screen.findByRole('button', { name: /Permiso de linear/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Leer y escribir' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Primero hay que conectar el servicio.');
    expect(screen.getByRole('button', { name: /Permiso de linear/ }).textContent).toContain('Sólo leer');
  });

  it('Cloudflare ofrece primero el clic y deja el token como alternativa', async () => {
    host();
    render(<ConnectorsSection focus="cloudflare" />);
    expect(await screen.findByRole('button', { name: 'Conectar' })).toBeTruthy();
    // El token no se muestra hasta que se lo pide: un solo camino a la vista.
    expect(screen.queryByLabelText('Token')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Usar un token' }));
    expect(screen.getByLabelText('Token')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Conectar' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Volver' }));
    expect(screen.queryByLabelText('Token')).toBeNull();
  });

  it('GitHub muestra el código para escribir en GitHub, y el token sigue como alternativa', async () => {
    const github: Server = { id: 'github', label: 'GitHub', url: 'https://api.githubcopilot.com/mcp', what: '', custom: false, connected: false, waiting: false, tools: [], error: null };
    host({ inicial: [...catalogo(), github] });
    render(<ConnectorsSection focus="github" />);
    expect(await screen.findByRole('button', { name: 'Usar un token' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Conectar' }));
    const codigo = (await screen.findByLabelText('Código para GitHub')) as HTMLInputElement;
    expect(codigo.value).toBe('ABCD-1234');
    expect(screen.getByText(/github\.com\/login\/device/)).toBeTruthy();
    // Con código no hace falta la dirección larga para copiar: es siempre la misma.
    expect(screen.queryByLabelText('Dirección para autorizar')).toBeNull();
  });

  // «Actualizar» con GitHub ya conectado abría GitHub pero no mostraba el código.
  it('GitHub conectado: «Actualizar» muestra el código para escribir en GitHub', async () => {
    const github: Server = {
      id: 'github', label: 'GitHub', url: 'https://api.githubcopilot.com/mcp', what: '', custom: false,
      connected: true, waiting: false, tools: [{ name: 'get_me', description: '', reads: true, trusted: false }], error: null,
    };
    host({ inicial: [...catalogo(), github] });
    render(<ConnectorsSection focus="github" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Actualizar' }));
    const codigo = (await screen.findByLabelText('Código para GitHub')) as HTMLInputElement;
    expect(codigo.value).toBe('ABCD-1234');
  });

  // Lucas, 13/12: muchas herramientas → cajita chica con scroll, buscador y prender varias de una.
  const MUCHAS = {
    connected: true,
    permission: 'lectura' as const,
    tools: [
      { name: 'get_me', description: '', reads: true, trusted: false },
      { name: 'list_issues', description: '', reads: true, trusted: false },
      { name: 'list_tags', description: '', reads: true, trusted: true },
      { name: 'search_code', description: '', reads: true, trusted: false },
      { name: 'merge_pull_request', description: '', reads: false, trusted: false },
    ],
  };

  it('el buscador filtra las herramientas y el contador dice cuántas están prendidas', async () => {
    host({ inicial: catalogo({ linear: MUCHAS }) });
    render(<ConnectorsSection focus="linear" />);
    expect(await screen.findByText('1 de 4 prendidas')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Buscar herramientas de linear'), { target: { value: 'list' } });
    expect(screen.getAllByRole('switch').map((s) => s.getAttribute('aria-label'))).toEqual([
      'list_issues corre sin preguntar',
      'list_tags corre sin preguntar',
    ]);
  });

  // Lucas, 13/12: con switches, la lista de nombres de arriba repetía lo de abajo.
  it('con switches no se repite la lista de herramientas arriba', async () => {
    host({ inicial: catalogo({ linear: MUCHAS }) });
    render(<ConnectorsSection focus="linear" />);
    await screen.findByText('1 de 4 prendidas');
    expect(screen.queryByText(/herramientas:/)).toBeNull();
  });

  it('«Prender todas» prende sólo las filtradas que estaban apagadas', async () => {
    const h = host({ inicial: catalogo({ linear: MUCHAS }) });
    render(<ConnectorsSection focus="linear" />);
    fireEvent.change(await screen.findByLabelText('Buscar herramientas de linear'), { target: { value: 'list' } });
    fireEvent.click(screen.getByRole('button', { name: 'Prender todas' }));
    await waitFor(() =>
      expect(h.calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([
        JSON.stringify({ tool: 'list_issues', trusted: true }),
      ]),
    );
    expect(await screen.findByText('2 de 4 prendidas')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Apagar todas' }));
    await waitFor(() =>
      expect(h.calls.filter((c) => c.method === 'PUT').map((c) => c.body).slice(1)).toEqual([
        JSON.stringify({ tool: 'list_issues', trusted: false }),
        JSON.stringify({ tool: 'list_tags', trusted: false }),
      ]),
    );
  });

  it('un error del último intento se muestra', async () => {
    host({ inicial: catalogo({ sentry: { error: 'No se dio permiso en el servicio. Podés intentarlo de nuevo.' } }) });
    render(<ConnectorsSection focus="sentry" />);
    expect(await screen.findByText('No se dio permiso en el servicio. Podés intentarlo de nuevo.')).toBeTruthy();
  });

  it('otro servidor MCP se agrega por dirección y se conecta desde su fila', async () => {
    const h = host();
    render(<ConnectorsSection focus="mcp" />);
    fireEvent.change(await screen.findByLabelText('Dirección del servidor MCP'), { target: { value: 'https://mi.servidor.test/mcp' } });
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Mío' } });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar' }));
    expect(await screen.findByText('Mío')).toBeTruthy();
    expect(h.calls.some((c) => c.path.endsWith('/connect'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Conectar' }));
    expect(((await screen.findByLabelText('Dirección para autorizar')) as HTMLInputElement).value).toBe(AUTH_URL);
    expect(h.calls.filter((c) => c.path.endsWith('/connect')).map((c) => c.path)).toEqual(['/v1/mcp/servers/srv-1/connect']);
    expect(JSON.parse(h.calls.find((c) => c.method === 'POST' && c.path === '/v1/mcp/servers')!.body!)).toEqual({
      url: 'https://mi.servidor.test/mcp',
      label: 'Mío',
    });
    expect(await screen.findByText('Mío')).toBeTruthy();
  });

  it('la espera se corta a los 5 minutos', async () => {
    host();
    render(<ConnectorsSection focus="notion" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Conectar' }));
    await screen.findByLabelText('Dirección para autorizar');
    const ahora = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(ahora + 6 * 60_000);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 2100));
    });
    expect(screen.getByRole('alert').textContent).toContain('Se cortó la espera');
  });
});
