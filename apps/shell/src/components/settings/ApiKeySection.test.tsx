// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { ApiKeySection } from './ApiKeySection';

/**
 * Red de seguridad antes del refactor de marcado (KERNEL-PLANO-BRIEF.md): el
 * único test que existía para este archivo probaba `predictApiKeyProvider`
 * (una función pura), nunca que el componente dibuja sus campos y sus
 * conexiones. Cubrimos eso acá para que perder una fila de contenido al sacar
 * las cajas con borde no pase desapercibido.
 */
const api = vi.hoisted(() => ({
  listProviderConnections: vi.fn(),
  createProviderConnection: vi.fn(),
  activateProviderConnection: vi.fn(),
  deleteProviderConnection: vi.fn(),
  probeProviderConnection: vi.fn(),
  discoverProviderModels: vi.fn(),
  connectOpenRouter: vi.fn(),
  openRouterConnectCount: vi.fn(),
}));
const tagsApi = vi.hoisted(() => ({
  listModelTags: vi.fn(),
  assignModelTag: vi.fn(),
  clearModelTag: vi.fn(),
  setModelTagMode: vi.fn(),
}));

vi.mock('../../app/providerConnectionsApi', () => api);
vi.mock('../../app/modelTagsApi', () => tagsApi);
// El puesto Observador vive adentro del Equipo: sin esto le pega al host de la máquina.
vi.mock('../../app/observerApi', () => ({ getObserver: vi.fn().mockRejectedValue(new Error('sin observador')), setObserver: vi.fn() }));
// Sin esto, cada test le hacía un fetch real al host-rs de la máquina (:8180):
// pasaba con o sin host porque el catch lo tragaba.
vi.mock('../../app/cliAgentsApi', () => ({ listCliAgents: vi.fn().mockResolvedValue({ clis: [] }) }));
// El Mecánico es la última fila del Equipo: lee quién es del host.
vi.mock('../../app/trajeApi', () => ({ getCuidador: vi.fn().mockResolvedValue({ modelo: 'local' }), elegirCuidador: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
  cleanup();
});

beforeEach(() => {
  tagsApi.listModelTags.mockResolvedValue({ tags: { arquitecto: null, peon: null } });
  const local = { target: 'local', model: null, model_ref: 'local' };
  tagsApi.assignModelTag.mockResolvedValue({ tags: { arquitecto: local, peon: local } });
  api.discoverProviderModels.mockResolvedValue({ ok: true, models: [] });
});

describe('ApiKeySection', () => {
  it('sin conexiones registradas, cada proveedor dice que está sin conectar', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [] });

    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    await waitFor(() => expect(api.listProviderConnections).toHaveBeenCalled());
    const deepseek = screen.getByRole('button', { name: /^DeepSeek/ });
    expect(deepseek.querySelector('.sr-only')?.textContent).toContain('sin conectar');
    expect(deepseek.getAttribute('aria-pressed')).toBe('false');
  });

  it('con una conexión activa, la cajita dice que está en uso y no repite el detalle de la credencial', async () => {
    api.listProviderConnections.mockResolvedValue({
      connections: [
        {
          id: 'conn-1',
          provider: 'deepseek',
          label: 'DeepSeek personal',
          base_url: 'https://api.deepseek.com/v1',
          default_model: 'deepseek-chat',
          protocol: 'openai_compatible',
          source: 'host',
          active: true,
          api_key_configured: true,
          status: 'available',
          model_count: 3,
          tags: {},
        },
      ],
    });

    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    const deepseek = await screen.findByRole('button', { name: /^DeepSeek.*en uso/ });
    fireEvent.click(deepseek);
    // 24/11: «Cloud actual (entorno) · activa · available · credencial en host» se fue: sobrecargaba.
    expect(await screen.findByRole('button', { name: 'Probar' })).toBeTruthy();
    expect(screen.queryByText(/credencial en host/)).toBeNull();
    expect(screen.queryByText('activa')).toBeNull();
    expect(screen.queryByText('available')).toBeNull();
  });

  it('con claves viejas del navegador, ofrece retirarlas', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [] });
    const onUpdate = vi.fn();

    render(<ApiKeySection apiKeys={{ openai: 'sk-vieja' }} onUpdate={onUpdate} />);

    const button = await screen.findByRole('button', { name: /retirarlas del navegador/i });
    // El `ConfirmButton` es su propio diálogo: el primer clic pregunta y el
    // segundo confirma (con "Deshacer" para restaurar, por eso el `onUndo`).
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: 'Retirar' }));
    expect(onUpdate).toHaveBeenCalledWith({});
  });

  // 28/11: en Cerebro → Modelos, los motores de voz, oído y visión van acá adentro.
  it('lo que se le pasa como `beforeTeam` queda después de los proveedores y antes del Equipo', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [] });

    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} beforeTeam={<div data-testid="motores" />} />);

    await waitFor(() => expect(api.listProviderConnections).toHaveBeenCalled());
    const motores = screen.getByTestId('motores');
    const after = (first: Element, second: Element) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(screen.getByRole('region', { name: 'Proveedores' }), motores)).toBe(true);
    expect(after(motores, screen.getByText('Equipo'))).toBe(true);
  });

  it('el Mecánico es la última fila del Equipo', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [] });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    const mecanico = await screen.findByRole('group', { name: 'Mecánico' });
    const after = (first: Element, second: Element) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(screen.getByText('Equipo'), mecanico)).toBe(true);
    // Ninguna fila después: es la última del Equipo.
    expect(screen.getAllByRole('group').filter((row) => after(mecanico, row) && !mecanico.contains(row))).toEqual([]);
    expect(within(mecanico).getByRole('radio', { name: 'Local', checked: true })).toBeTruthy();
  });

  it('OpenRouter se conecta con un clic: abre el navegador y, al volver a la ventana, ya está conectado', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [] });
    api.connectOpenRouter.mockResolvedValue({ authorize_url: 'https://openrouter.ai/auth?x=1', opened: true, completed: 0 });
    const onHostSynced = vi.fn();
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} onHostSynced={onHostSynced} />);
    fireEvent.click(await screen.findByRole('button', { name: /^OpenRouter/ }));

    fireEvent.click(await screen.findByRole('button', { name: 'Conectar con tu cuenta' }));

    expect(await screen.findByText(/Se abrió OpenRouter en el navegador/)).toBeTruthy();
    expect(api.connectOpenRouter).toHaveBeenCalledTimes(1);
    // La persona acepta en el navegador y vuelve: la conexión ya está en el host.
    api.listProviderConnections.mockResolvedValue({
      connections: [
        {
          id: 'pc_or', provider: 'openrouter', label: 'OpenRouter', base_url: 'https://openrouter.ai/api/v1',
          default_model: 'openrouter/free', protocol: 'openai_compatible', source: 'user', active: false,
          api_key_configured: true, status: 'unknown', model_count: 2, tags: {}, free_models: ['b/gratis:free'],
        },
      ],
    });
    api.openRouterConnectCount.mockResolvedValue({ completed: 1 });
    fireEvent.focus(window);

    expect(await screen.findByText(/OpenRouter quedó conectado/)).toBeTruthy();
    await waitFor(() => expect(onHostSynced).toHaveBeenCalled());
  });

  it('con OpenRouter ya conectado, volver sin haber aceptado no dice que quedó conectado', async () => {
    const previa = {
      id: 'pc_or', provider: 'openrouter', label: 'OpenRouter', base_url: 'https://openrouter.ai/api/v1',
      default_model: 'openrouter/free', protocol: 'openai_compatible', source: 'user', active: false,
      api_key_configured: true, status: 'unknown', model_count: 2, tags: {},
    };
    api.listProviderConnections.mockResolvedValue({ connections: [previa] });
    api.connectOpenRouter.mockResolvedValue({ authorize_url: 'https://openrouter.ai/auth?x=1', opened: true, completed: 0 });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /^OpenRouter/ }));
    // Ya conectado, conectar de nuevo va plegado en «Otra clave» (16/12).
    fireEvent.click(await screen.findByRole('button', { name: 'Otra clave' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Conectar con tu cuenta' }));
    await screen.findByText(/Se abrió OpenRouter en el navegador/);
    api.openRouterConnectCount.mockResolvedValue({ completed: 0 });

    // Vuelve a la ventana sin haber aceptado: ya había una key, pero ninguna conexión terminó.
    fireEvent.focus(window);
    await waitFor(() => expect(api.openRouterConnectCount).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/OpenRouter quedó conectado/)).toBeNull();

    // Ahora sí aceptó: el host terminó una conexión.
    api.openRouterConnectCount.mockResolvedValue({ completed: 1 });
    fireEvent.focus(window);
    expect(await screen.findByText(/OpenRouter quedó conectado/)).toBeTruthy();
  });

  it('si no puede confirmar la conexión de OpenRouter, lo deja en el log (optimus 16/12)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.listProviderConnections.mockResolvedValue({ connections: [] });
    api.connectOpenRouter.mockResolvedValue({ authorize_url: 'https://openrouter.ai/auth?x=1', opened: true, completed: 0 });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /^OpenRouter/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Conectar con tu cuenta' }));
    await screen.findByText(/Se abrió OpenRouter en el navegador/);
    api.openRouterConnectCount.mockRejectedValue(new Error('host caído'));

    fireEvent.focus(window);

    await waitFor(() => expect(warn.mock.calls.some((call) => String(call.join(' ')).includes('OpenRouter'))).toBe(true));
    warn.mockRestore();
  });

  it('si el navegador no se abre, muestra la dirección para abrirla a mano', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [] });
    api.connectOpenRouter.mockResolvedValue({ authorize_url: 'https://openrouter.ai/auth?x=1', opened: false, completed: 0 });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /^OpenRouter/ }));

    fireEvent.click(await screen.findByRole('button', { name: 'Conectar con tu cuenta' }));

    expect(await screen.findByText(/https:\/\/openrouter\.ai\/auth\?x=1/)).toBeTruthy();
  });

  it('los demás proveedores no ofrecen conectar con la cuenta', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [] });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    fireEvent.click(await screen.findByRole('button', { name: /^DeepSeek/ }));

    expect(await screen.findByRole('button', { name: 'Conectar' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Conectar con tu cuenta' })).toBeNull();
  });
});
