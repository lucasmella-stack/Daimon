// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ getObserver: vi.fn(), setObserver: vi.fn() }));
vi.mock('../../app/observerApi', () => api);

import { loadBrakes } from '../../app/observer/policy';
import { observerEnabled } from '../../hooks/useObserver';
import { IdeasSection } from './IdeasSection';

beforeEach(() => {
  api.getObserver.mockResolvedValue({ enabled: false, target: 'local', model: null, available: true });
});
afterEach(() => {
  vi.clearAllMocks();
  cleanup();
  localStorage.clear();
});

const toggle = () => screen.findByRole('switch', { name: 'Que Daimon ofrezca ideas por su cuenta' });

describe('IdeasSection: las Ideas, con lo demás que Daimon hace por su cuenta', () => {
  it('nace apagada, dice cómo pedir una idea y no muestra los tiempos', async () => {
    render(<IdeasSection />);
    expect((await toggle()).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Qué es «Ideas por su cuenta»' }));
    expect(screen.getByText(/sólo da ideas cuando se las pedís/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Esperar más entre ideas' })).toBeNull();
  });

  it('prenderla se guarda en el host con el modelo que haya ahora, y rige en el momento', async () => {
    api.setObserver.mockResolvedValue({ enabled: true, target: 'pc_glm', model: 'glm-5.2', available: true });
    render(<IdeasSection />);
    const control = await toggle();
    // El modelo se cambió en Modelos con Ajustes abierto: no se pisa con el viejo.
    api.getObserver.mockResolvedValue({ enabled: false, target: 'pc_glm', model: 'glm-5.2', available: true });

    fireEvent.click(control);

    await waitFor(() => expect(api.setObserver).toHaveBeenCalledWith(true, 'pc_glm', 'glm-5.2'));
    await waitFor(() => expect(observerEnabled()).toBe(true));
    expect(await screen.findByRole('button', { name: 'Esperar más entre ideas' })).toBeTruthy();
  });

  it('si el host rechaza el cambio, lo dice y queda como estaba', async () => {
    api.setObserver.mockRejectedValue(new Error('sin permiso'));
    render(<IdeasSection />);
    fireEvent.click(await toggle());
    expect(await screen.findByText('No se pudo guardar: sin permiso')).toBeTruthy();
    expect((await toggle()).getAttribute('aria-checked')).toBe('false');
  });

  it('prendida, entre ideas se puede esperar hasta 4 horas y no más', async () => {
    api.getObserver.mockResolvedValue({ enabled: true, target: 'local', model: null, available: true });
    render(<IdeasSection />);
    const more = await screen.findByRole('button', { name: 'Esperar más entre ideas' });

    fireEvent.click(more);
    expect(loadBrakes().cooldownMin).toBe(6);
    for (let i = 0; i < 40; i += 1) fireEvent.click(more);
    expect(loadBrakes().cooldownMin).toBe(240);
    expect(screen.getByDisplayValue('4 h')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Mirar antes si te trabás' }));
    expect(loadBrakes().stuckMin).toBe(3);
  });

  it('con un host que no conoce al Observador, la sección no se dibuja', async () => {
    api.getObserver.mockRejectedValue(new Error('HTTP 404'));
    const { container } = render(<IdeasSection />);
    await waitFor(() => expect(api.getObserver).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });
});
