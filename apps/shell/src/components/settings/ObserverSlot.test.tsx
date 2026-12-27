// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import type { ProviderConnection } from '../../app/providerConnectionsApi';

const api = vi.hoisted(() => ({ getObserver: vi.fn(), setObserver: vi.fn() }));
vi.mock('../../app/observerApi', () => api);

import { ObserverSlot } from './ObserverSlot';

const GLM = { id: 'pc_glm', provider: 'zhipu', label: 'zhipu', default_model: 'glm-5.2', api_key_configured: true, active: false, status: 'available', model_count: 1, tags: {} } as unknown as ProviderConnection;
const SIN_CLAVE = { ...GLM, id: 'pc_x', provider: 'openai', default_model: 'gpt-4o', api_key_configured: false } as unknown as ProviderConnection;

beforeAll(() => {
  window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })) as unknown as typeof window.matchMedia;
});
beforeEach(() => {
  api.getObserver.mockResolvedValue({ enabled: false, target: 'local', model: null, available: true });
});
afterEach(() => {
  vi.clearAllMocks();
  cleanup();
  localStorage.clear();
});

const mount = () => render(<ObserverSlot connections={[GLM, SIN_CLAVE]} modelsByConnection={{ pc_glm: ['glm-5.2'] }} />);
const slot = () => screen.findByRole('group', { name: 'Proactivo' });

describe('ObserverSlot: el puesto Proactivo en Modelos', () => {
  it('local: dice «Modelo local» y la explicación va en el signo de pregunta; acá no hay interruptor', async () => {
    mount();
    expect((await slot()).textContent).toContain('Modelo local');
    // 24/11: la explicación no va escrita debajo, sale al tocar el signo de pregunta.
    expect(screen.queryByText(/Ajustes → Proactividad/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Qué es «Proactivo»' }));
    expect(screen.getByRole('dialog', { name: 'Proactivo' }).textContent).toContain('Ajustes → Proactividad');
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Esperar más entre ideas' })).toBeNull();
  });

  // Con nube, lo que hay en pantalla sale de la máquina: se dice mientras esté elegido.
  it('ofrece el local y los modelos con credencial, y con nube avisa a quién se manda la pantalla', async () => {
    api.setObserver.mockResolvedValue({ enabled: false, target: 'pc_glm', model: 'glm-5.2', available: true });
    mount();
    await slot();
    // Mientras tanto se prendió desde Ajustes: elegir modelo no lo vuelve a apagar.
    api.getObserver.mockResolvedValue({ enabled: true, target: 'local', model: null, available: true });

    fireEvent.click(screen.getByRole('button', { name: /^Modelo del Proactivo/ }));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Modelo local', 'glm-5.2 · Z.ai / GLM']);
    fireEvent.click(screen.getByRole('option', { name: 'glm-5.2 · Z.ai / GLM' }));

    await waitFor(() => expect(api.setObserver).toHaveBeenCalledWith(true, 'pc_glm', 'glm-5.2'));
    // Y la captura de la pantallita en vivo también: se dice antes de que pase.
    expect((await slot()).textContent).toContain('El texto de lo que tenés abierto en la app se manda a Z.ai / GLM. Lo que le señalás a Daimon no: eso lo ve el modelo elegido para ver.');
  });

  it('si la conexión elegida ya no está, dice que piensa el local', async () => {
    api.getObserver.mockResolvedValue({ enabled: true, target: 'pc_borrada', model: 'glm-5.2', available: false });
    mount();
    expect((await slot()).textContent).toContain('piensa el modelo local');
    expect((await slot()).textContent).not.toContain('se manda a');
  });

  it('si el host rechaza el cambio, lo dice', async () => {
    api.setObserver.mockRejectedValue(new Error('unknown provider connection'));
    mount();
    await slot();
    fireEvent.click(screen.getByRole('button', { name: /^Modelo del Proactivo/ }));
    fireEvent.click(screen.getByRole('option', { name: 'glm-5.2 · Z.ai / GLM' }));
    await waitFor(async () => expect((await slot()).textContent).toContain('No se pudo guardar: unknown provider connection'));
  });

  it('con un host que no conoce al Observador, el puesto no se dibuja', async () => {
    api.getObserver.mockRejectedValue(new Error('HTTP 404'));
    mount();
    await waitFor(() => expect(api.getObserver).toHaveBeenCalled());
    expect(screen.queryByRole('group', { name: 'Proactivo' })).toBeNull();
  });
});
