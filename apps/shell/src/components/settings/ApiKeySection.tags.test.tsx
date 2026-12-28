// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import type { ModelTagAssignments } from '../../app/modelTagsApi';
import type { ProviderConnection } from '../../app/providerConnectionsApi';

const api = vi.hoisted(() => ({
  listProviderConnections: vi.fn(),
  createProviderConnection: vi.fn(),
  activateProviderConnection: vi.fn(),
  deleteProviderConnection: vi.fn(),
  probeProviderConnection: vi.fn(),
  discoverProviderModels: vi.fn(),
}));
const tagsApi = vi.hoisted(() => ({ listModelTags: vi.fn(), assignModelTag: vi.fn(), clearModelTag: vi.fn(), setModelTagMode: vi.fn(), setModelTagEffort: vi.fn() }));
const variants = vi.hoisted(() => ({ useModelVariants: vi.fn((_model: string | undefined): string[] => []) }));
const cliApi = vi.hoisted(() => ({ listCliAgents: vi.fn() }));

vi.mock('../../app/providerConnectionsApi', () => api);
vi.mock('../../app/modelTagsApi', () => tagsApi);
// El puesto Observador vive adentro del Equipo: sin esto le pega al host de la máquina.
vi.mock('../../app/observerApi', () => ({ getObserver: vi.fn().mockRejectedValue(new Error('sin observador')), setObserver: vi.fn() }));
vi.mock('../../app/cliAgentsApi', () => cliApi);
vi.mock('../../hooks/useModelVariants', () => variants);

import { ApiKeySection } from './ApiKeySection';

function connection(id: string, label: string): ProviderConnection {
  return {
    id,
    provider: 'openrouter',
    label,
    base_url: 'https://openrouter.ai/api/v1',
    default_model: 'anthropic/claude-opus-5',
    protocol: 'openai_compatible',
    source: 'user',
    active: false,
    api_key_configured: true,
    status: 'unknown',
    model_count: 0,
    tags: {},
  };
}

const tags: ModelTagAssignments = {
  arquitecto: { target: 'pc_a', model: 'anthropic/claude-opus-5', model_ref: 'connection:pc_a/anthropic/claude-opus-5' },
  peon: { target: 'local', model: null, model_ref: 'local' },
};

beforeAll(() => {
  window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })) as unknown as typeof window.matchMedia;
});
beforeEach(() => {
  api.discoverProviderModels.mockResolvedValue({ ok: true, models: [] });
  cliApi.listCliAgents.mockResolvedValue({ clis: [] });
});
afterEach(() => {
  vi.clearAllMocks();
  cleanup();
  localStorage.clear();
});

const slot = (name: string) => screen.getByRole('group', { name });

describe('ApiKeySection · el equipo y las conexiones se cargan por separado', () => {
  it('cada puesto muestra el modelo que dice el host', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [connection('pc_a', 'Cuenta A')] });
    tagsApi.listModelTags.mockResolvedValue({ tags });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    await waitFor(() => expect(slot('Arquitecto').textContent).toContain('anthropic/claude-opus-5'));
    expect(slot('Peón').textContent).toContain('Modelo local');
  });

  it('si fallan las etiquetas, las conexiones siguen en pantalla con sus controles', async () => {
    // Las dos llamadas son independientes: perder `/tags` no puede borrar una
    // respuesta perfectamente buena de conexiones.
    api.listProviderConnections.mockResolvedValue({ connections: [connection('pc_a', 'Cuenta A')] });
    tagsApi.listModelTags.mockRejectedValue(new Error('etiquetas caídas'));
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    fireEvent.click(await screen.findByRole('button', { name: /^OpenRouter.*conectado/ }));
    const trash = await screen.findByRole('button', { name: 'Borrar' });
    // 24/11: las acciones de la conexión van en la línea del nombre del proveedor.
    const box = trash.closest('[data-provider-open]') as HTMLElement;
    expect(within(box).getByRole('button', { name: /Probar/ })).toBeTruthy();
    expect(screen.getByText('No se pudieron leer las etiquetas: etiquetas caídas')).toBeTruthy();
    // Sin etiquetas, el equipo no afirma ningún modelo.
    expect(slot('Arquitecto').textContent).toContain('El host no dijo qué modelo usa.');
  });

  it('si fallan las conexiones, el mensaje lo dice y el equipo no reasigna nada', async () => {
    api.listProviderConnections.mockRejectedValue(new Error('conexiones caídas'));
    tagsApi.listModelTags.mockResolvedValue({ tags });
    localStorage.clear(); // los dos puestos en "Por defecto": es cuando podría reasignar a ciegas
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    await waitFor(() => expect(screen.getByText(/conexiones caídas/)).toBeTruthy());
    expect(screen.getByRole('button', { name: /^OpenRouter/ }).textContent).toContain('sin conectar');
    expect(tagsApi.assignModelTag).not.toHaveBeenCalled();
  });

  it('elegir un modelo a mano lo manda al host y pinta lo que el host contesta', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [connection('pc_a', 'Cuenta A')] });
    api.discoverProviderModels.mockResolvedValue({ ok: true, models: ['anthropic/claude-opus-5', 'anthropic/claude-fable-5'] });
    tagsApi.listModelTags.mockResolvedValue({ tags });
    tagsApi.assignModelTag.mockResolvedValue({
      tags: { ...tags, peon: { target: 'pc_a', model: 'anthropic/claude-fable-5', model_ref: 'connection:pc_a/anthropic/claude-fable-5' } },
    });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    await waitFor(() => expect(slot('Peón').textContent).toContain('Modelo local'));
    fireEvent.click(within(slot('Peón')).getByRole('button', { name: /Modelo de/ }));
    fireEvent.click(await screen.findByRole('option', { name: /claude-fable-5/ }));

    await waitFor(() => expect(tagsApi.assignModelTag).toHaveBeenCalledWith('peon', 'pc_a', 'anthropic/claude-fable-5'));
    await waitFor(() => expect(slot('Peón').textContent).toContain('claude-fable-5'));
  });

  it('si el host rechaza el modelo elegido, dice por qué', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [connection('pc_a', 'Cuenta A')] });
    tagsApi.listModelTags.mockResolvedValue({ tags });
    tagsApi.assignModelTag.mockRejectedValue(new Error('la conexión no tiene ese modelo'));
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    await waitFor(() => expect(slot('Peón').textContent).toContain('Modelo local'));
    fireEvent.click(within(slot('Peón')).getByRole('button', { name: /Modelo de/ }));
    fireEvent.click(await screen.findByRole('option', { name: /claude-opus-5/ }));

    expect(await screen.findByText('la conexión no tiene ese modelo')).toBeTruthy();
  });

  // El modo (Por defecto / Manual) lo guarda y lo resuelve el host (2/10).
  it('muestra el modo que dice el host y no le pide nada al cargar', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [connection('pc_a', 'Cuenta A')] });
    tagsApi.listModelTags.mockResolvedValue({ tags, modes: { arquitecto: 'default', peon: 'manual' } });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    await waitFor(() => expect(within(slot('Arquitecto')).getByRole('radio', { name: 'Por defecto' }).getAttribute('aria-checked')).toBe('true'));
    expect(within(slot('Peón')).getByRole('radio', { name: 'Manual' }).getAttribute('aria-checked')).toBe('true');
    expect(tagsApi.assignModelTag).not.toHaveBeenCalled();
    expect(tagsApi.setModelTagMode).not.toHaveBeenCalled();
  });

  it('pasar a "Por defecto" se lo pide al host y pinta el modelo que el host resolvió', async () => {
    const local = { target: 'local', model: null, model_ref: 'local' };
    api.listProviderConnections.mockResolvedValue({ connections: [connection('pc_a', 'Cuenta A')] });
    tagsApi.listModelTags.mockResolvedValue({ tags: { arquitecto: local, peon: local }, modes: { arquitecto: 'manual', peon: 'manual' } });
    tagsApi.setModelTagMode.mockResolvedValue({ tags, modes: { arquitecto: 'default', peon: 'manual' } });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    await waitFor(() => expect(slot('Arquitecto').textContent).toContain('Modelo local'));
    fireEvent.click(within(slot('Arquitecto')).getByRole('radio', { name: 'Por defecto' }));

    await waitFor(() => expect(tagsApi.setModelTagMode).toHaveBeenCalledWith('arquitecto', 'default'));
    await waitFor(() => expect(slot('Arquitecto').textContent).toContain('claude-opus-5'));
    expect(within(slot('Arquitecto')).getByRole('radio', { name: 'Por defecto' }).getAttribute('aria-checked')).toBe('true');
  });

  // Lucas, 1/12: el esfuerzo del Equipo se configura acá y lo guarda el host.
  it('elegir el esfuerzo de un puesto se lo pide al host y queda el que el host devuelve', async () => {
    variants.useModelVariants.mockImplementation((model) => (model === 'anthropic/claude-opus-5' ? ['low', 'high'] : []));
    api.listProviderConnections.mockResolvedValue({ connections: [connection('pc_a', 'Cuenta A')] });
    tagsApi.listModelTags.mockResolvedValue({ tags, modes: { arquitecto: 'manual', peon: 'manual' }, efforts: { arquitecto: null, peon: null } });
    tagsApi.setModelTagEffort.mockResolvedValue({ tags, modes: { arquitecto: 'manual', peon: 'manual' }, efforts: { arquitecto: 'high', peon: null } });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    fireEvent.click(await within(slot('Arquitecto')).findByRole('button', { name: 'Esfuerzo: Default' }));
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Esfuerzo' }), { key: 'End' });

    await waitFor(() => expect(tagsApi.setModelTagEffort).toHaveBeenCalledWith('arquitecto', 'high'));
    expect(await within(slot('Arquitecto')).findByRole('button', { name: 'Esfuerzo: Alto' })).toBeTruthy();
  });

  it('si el host no puede cambiar el modo, lo dice y el puesto queda como estaba', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [connection('pc_a', 'Cuenta A')] });
    tagsApi.listModelTags.mockResolvedValue({ tags, modes: { arquitecto: 'manual', peon: 'manual' } });
    tagsApi.setModelTagMode.mockRejectedValue(new Error('el host no respondió'));
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);

    await waitFor(() => expect(slot('Peón').textContent).toContain('Modelo local'));
    fireEvent.click(within(slot('Peón')).getByRole('radio', { name: 'Por defecto' }));

    expect(await screen.findByText('el host no respondió')).toBeTruthy();
    expect(within(slot('Peón')).getByRole('radio', { name: 'Manual' }).getAttribute('aria-checked')).toBe('true');
  });

  it('si las etiquetas dejan de leerse, tampoco se afirma el modo de antes', async () => {
    api.listProviderConnections.mockResolvedValue({ connections: [connection('pc_a', 'Cuenta A')] });
    tagsApi.listModelTags.mockResolvedValue({ tags, modes: { arquitecto: 'default', peon: 'default' } });
    tagsApi.setModelTagMode.mockRejectedValue(new Error('host caído'));
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);
    await waitFor(() => expect(within(slot('Arquitecto')).getByRole('radio', { name: 'Por defecto' })).toBeTruthy());

    // El siguiente refresco (tras probar la conexión) ya no trae etiquetas.
    tagsApi.listModelTags.mockRejectedValue(new Error('etiquetas caídas'));
    api.probeProviderConnection.mockResolvedValue({ message: 'ok' });
    fireEvent.click(await screen.findByRole('button', { name: /^OpenRouter/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Probar' }));

    await waitFor(() => expect(slot('Arquitecto').textContent).toContain('El host no dijo qué modelo usa.'));
    expect(within(slot('Arquitecto')).queryByRole('radio', { name: 'Por defecto' })).toBeNull();
  });

  it('el resultado de probar un proveedor no queda a la vista al abrir otro', async () => {
    api.probeProviderConnection.mockResolvedValue({ status: 'insufficient_balance', message: 'sin saldo' });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /^OpenRouter/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Probar' }));
    expect(await screen.findByText(/no tiene saldo/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^DeepSeek/ }));

    expect(screen.queryByText(/no tiene saldo/)).toBeNull();
  });

  // La nube está disponible para el chat cuando hay una conexión en uso.
  it('el puesto Chat ofrece la nube sólo si hay una conexión en uso', async () => {
    const onChange = vi.fn();
    api.listProviderConnections.mockResolvedValue({ connections: [connection('pc_a', 'Cuenta A')] });
    tagsApi.listModelTags.mockResolvedValue({ tags });
    const view = render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} chatRoute={{ mode: 'local_only', localReady: true, onChange }} />);
    await waitFor(() => expect(slot('Peón').textContent).toContain('Modelo local'));
    fireEvent.click(within(slot('Chat')).getByRole('button', { name: /^Quién contesta el chat/ }));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Sólo local']);
    view.unmount();

    api.listProviderConnections.mockResolvedValue({ connections: [{ ...connection('pc_a', 'Cuenta A'), active: true }] });
    render(<ApiKeySection apiKeys={{}} onUpdate={() => {}} chatRoute={{ mode: 'local_only', localReady: true, onChange }} />);
    await waitFor(() => expect(slot('Peón').textContent).toContain('Modelo local'));
    fireEvent.click(within(slot('Chat')).getByRole('button', { name: /^Quién contesta el chat/ }));
    await waitFor(() => expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Sólo local', 'Local, y preguntar si falla', 'Siempre nube']));
    fireEvent.click(screen.getByRole('option', { name: 'Siempre nube' }));
    expect(onChange).toHaveBeenCalledWith('cloud_always');
  });
});
