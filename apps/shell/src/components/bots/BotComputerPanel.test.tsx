// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { logger } from '../../app/logger';
import { BotComputerPanel } from './BotComputerPanel';

type Estado = { exists: boolean; state: string; control: 'bot' | 'persona'; request: string | null; error: string | null; docker: boolean; server: string | null; outdated?: boolean };

/** Un host falso con una computadora: responde estado, visor y control, y anota cada pedido. */
function host(inicial: Partial<Estado>, lugares: { local: boolean; servers: { id: string; name: string; address: string }[] } = { local: true, servers: [] }) {
  const estado: Estado = { exists: true, state: 'encendida', control: 'bot', request: null, error: null, docker: true, server: null, ...inicial };
  const pedidos: { url: string; method: string; body?: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      pedidos.push({ url, method, body: init.body as string | undefined });
      if (url.endsWith('/v1/bot-servers')) return new Response(JSON.stringify(lugares));
      if (url.endsWith('/viewer')) {
        const solo = estado.control === 'persona' ? 0 : 1;
        return new Response(JSON.stringify({ url: `http://127.0.0.1:6080/vnc.html?view_only=${solo}`, control: estado.control }));
      }
      if (url.endsWith('/control')) {
        estado.control = JSON.parse(String(init.body)).person ? 'persona' : 'bot';
        estado.request = null;
        return new Response(JSON.stringify({ control: estado.control }));
      }
      if (method === 'POST' && url.endsWith('/computer')) estado.state = 'creando';
      if (method === 'POST' && url.endsWith('/update')) Object.assign(estado, { exists: false, state: 'creando', outdated: false });
      if (method === 'DELETE') Object.assign(estado, { exists: false, state: 'sin_crear' });
      return new Response(JSON.stringify(estado));
    }),
  );
  return { estado, pedidos };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const panel = () => render(<BotComputerPanel botId="bot_1" botName="Notas" onClose={() => undefined} />);

describe('BotComputerPanel', () => {
  it('encendida: muestra su escritorio sólo para mirar', async () => {
    host({});
    panel();
    const visor = (await screen.findByTitle('Escritorio de Notas')) as HTMLIFrameElement;
    expect(visor.src).toContain('view_only=1');
    expect(screen.getByText('Mirando: la usa Notas.')).toBeTruthy();
  });

  it('tomar el control recarga el escritorio con mouse y teclado, y se puede devolver', async () => {
    const { pedidos } = host({});
    panel();
    await screen.findByTitle('Escritorio de Notas');
    fireEvent.click(screen.getByRole('button', { name: /Tomar el control/ }));
    await waitFor(() => expect((screen.getByTitle('Escritorio de Notas') as HTMLIFrameElement).src).toContain('view_only=0'));
    expect(screen.getByText('La estás usando vos: el bot espera.')).toBeTruthy();
    expect(pedidos.find((p) => p.url.endsWith('/control'))?.body).toBe('{"person":true}');
    fireEvent.click(screen.getByRole('button', { name: /Ya terminé/ }));
    await waitFor(() => expect((screen.getByTitle('Escritorio de Notas') as HTMLIFrameElement).src).toContain('view_only=1'));
  });

  it('sin computadora: se crea con un pedido JSON y avisa que se está armando', async () => {
    const { pedidos } = host({ exists: false, state: 'sin_crear' });
    panel();
    const crearla = (await screen.findByRole('button', { name: 'Crear su computadora' })) as HTMLButtonElement;
    await waitFor(() => expect(crearla.disabled).toBe(false));
    fireEvent.click(crearla);
    expect(await screen.findByText(/Armando la computadora/)).toBeTruthy();
    const crear = pedidos.find((p) => p.method === 'POST');
    expect(crear?.body).toBe('{}');
  });

  it('borrar pide confirmación antes', async () => {
    const { pedidos } = host({ state: 'apagada' });
    panel();
    fireEvent.click(await screen.findByRole('button', { name: 'Borrar la computadora' }));
    expect(pedidos.some((p) => p.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Sí, borrar' }));
    await waitFor(() => expect(pedidos.some((p) => p.method === 'DELETE')).toBe(true));
    expect(await screen.findByRole('button', { name: 'Crear su computadora' })).toBeTruthy();
  });

  it('sin Docker lo dice en vez de ofrecer crearla', async () => {
    host({ exists: false, state: 'sin_docker', docker: false });
    panel();
    expect(await screen.findByText(/no tiene Docker/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Crear su computadora' })).toBeNull();
  });

  it('si la creación falló, muestra el motivo', async () => {
    host({ exists: false, state: 'sin_crear', error: 'No se pudo armar la imagen de la computadora. Probá de nuevo.' });
    panel();
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudo armar la imagen');
  });

  it('cuando el bot pide el control, lo muestra arriba con un solo botón para tomarlo', async () => {
    host({ request: 'Poné la clave del banco' });
    panel();
    expect((await screen.findByRole('status')).textContent).toContain('Notas te pide: Poné la clave del banco');
    const botones = screen.getAllByRole('button', { name: /Tomar el control/ });
    expect(botones).toHaveLength(1);
    fireEvent.click(botones[0]!);
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(screen.getByText('La estás usando vos: el bot espera.')).toBeTruthy();
  });

  it('«Ya terminé» está al lado de tomar el control, lo devuelve y avisa a la charla', async () => {
    const { pedidos } = host({ request: 'Cerrá la ventana' });
    const onDone = vi.fn();
    render(<BotComputerPanel botId="bot_1" botName="Notas" onDone={onDone} onClose={() => undefined} />);
    const pedido = await screen.findByRole('status');
    expect(within(pedido).getAllByRole('button').map((b) => b.textContent)).toEqual(['Tomar el control', 'Ya terminé']);
    fireEvent.click(within(pedido).getByRole('button', { name: 'Ya terminé' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(pedidos.find((p) => p.url.endsWith('/control'))?.body).toBe('{"person":false}');
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  });

  it('un pedido que llega con el panel abierto se ve sin esperar', async () => {
    const { estado } = host({});
    const { rerender } = render(<BotComputerPanel botId="bot_1" botName="Notas" requestAt={null} onClose={() => undefined} />);
    await screen.findByTitle('Escritorio de Notas');
    estado.request = 'Resolvé el captcha';
    rerender(<BotComputerPanel botId="bot_1" botName="Notas" requestAt={1} onClose={() => undefined} />);
    expect((await screen.findByRole('status')).textContent).toContain('Resolvé el captcha');
  });

  it('con servidores, se elige dónde crearla y el pedido lleva el servidor', async () => {
    const { pedidos } = host({ exists: false, state: 'sin_crear' }, { local: true, servers: [{ id: 'srv_1', name: 'Hetzner', address: 'bot@h:22' }] });
    panel();
    const hetzner = await screen.findByRole('radio', { name: 'Hetzner' });
    expect(screen.getByRole('radio', { name: 'Esta PC' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(hetzner);
    fireEvent.click(screen.getByRole('button', { name: 'Crear su computadora' }));
    await waitFor(() => expect(pedidos.find((p) => p.method === 'POST')?.body).toBe('{"server":"srv_1"}'));
  });

  it('sin Docker acá, el primer servidor queda elegido y no se ofrece esta compu', async () => {
    host({ exists: false, state: 'sin_crear' }, { local: false, servers: [{ id: 'srv_1', name: 'Hetzner', address: 'bot@h:22' }] });
    panel();
    expect((await screen.findByRole('radio', { name: 'Hetzner' })).getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByRole('radio', { name: 'Esta PC' })).toBeNull();
  });

  it('una computadora vieja ofrece actualizarse y lo pide como JSON', async () => {
    const { pedidos } = host({ outdated: true });
    panel();
    fireEvent.click(await screen.findByRole('button', { name: 'Actualizar' }));
    expect(await screen.findByText(/Armando la computadora/)).toBeTruthy();
    const pedido = pedidos.find((p) => p.url.endsWith('/computer/update'));
    expect(pedido?.method).toBe('POST');
    expect(pedido?.body).toBe('{}');
  });

  it('al día, o mientras la usás vos, no ofrece actualizarla', async () => {
    host({});
    panel();
    await screen.findByTitle('Escritorio de Notas');
    expect(screen.queryByRole('button', { name: 'Actualizar' })).toBeNull();
    cleanup();
    host({ outdated: true, control: 'persona' });
    panel();
    await screen.findByTitle('Escritorio de Notas');
    expect(screen.queryByRole('button', { name: 'Actualizar' })).toBeNull();
  });

  it('dice en qué servidor vive', async () => {
    host({ server: 'Hetzner' });
    panel();
    expect(await screen.findByText(/en Hetzner/)).toBeTruthy();
  });
});

describe('BotComputerPanel: lo que falla queda en el registro', () => {
  it.each([
    ['/viewer', 'encendida'],
    ['/v1/bot-servers', 'sin_crear'],
  ])('%s', async (ruta, state) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    host({ state });
    const bien = fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
      url.endsWith(ruta) ? Promise.reject(new TypeError('sin conexión')) : bien(url, init));
    panel();
    await waitFor(() => expect(warn).toHaveBeenCalledWith(expect.any(String), expect.any(Error)));
    warn.mockRestore();
  });
});
