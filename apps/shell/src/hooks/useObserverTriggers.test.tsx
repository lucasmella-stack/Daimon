// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

const api = vi.hoisted(() => ({ getObserver: vi.fn(), suggestIdea: vi.fn() }));
vi.mock('../app/observerApi', () => api);

import { SETTINGS_STORAGE_KEY } from '../app/identity';
import { __resetNotifyForTests, notify } from '../app/notify';
import { saveBrakes } from '../app/observer/policy';
import { dismissObserver, observerState, openIdea, setObserverEnabled } from './useObserver';
import { useObserverTriggers } from './useObserverTriggers';

const MIN = 60_000;
const idea = (suggestion: string | null) => ({ suggestion, source: 'local', model: 'qwen3-vl', memories: 0 });

type Run = { id: string; status: string } | null;

function Probe({ section, run = null }: { section: string; run?: Run }) {
  useObserverTriggers({ section, name: 'Marvin', run });
  return null;
}

/** Monta con el Observador prendido o apagado, ya leído del host. */
async function mount(enabled: boolean, section = 'Editor') {
  api.getObserver.mockResolvedValue({ enabled, target: 'local', model: null, available: true });
  const view = render(<Probe section={section} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  return view;
}

const triggers = () => api.suggestIdea.mock.calls.map(([request]) => request.trigger);
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '<main><p>Editor — algo en pantalla</p></main>';
  api.suggestIdea.mockResolvedValue(idea('Una idea.'));
  saveBrakes({ cooldownMin: 5, stuckMin: 4 });
});
afterEach(() => {
  act(() => dismissObserver());
  setObserverEnabled(false);
  __resetNotifyForTests();
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  localStorage.clear();
  document.body.innerHTML = '';
});

describe('useObserverTriggers: cuándo mira por su cuenta', () => {
  it('apagado no mira nunca, falle lo que falle', async () => {
    await mount(false);
    act(() => { notify('Clone falló', 'error'); });
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(20 * MIN); });
    expect(api.suggestIdea).not.toHaveBeenCalled();
  });

  // Lucas, 22/11: lo proactivo en un solo lugar, y el horario vale para todo. Hasta ese día las
  // ideas salían también en el no molestar.
  it('en el horario de no molestar no ofrece ideas; fuera de él, sí', async () => {
    const quiet = (from: number, to: number) => {
      const week = Object.fromEntries(
        ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) => [day, { workFrom: null, workTo: null, quietFrom: from, quietTo: to }]),
      );
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ profile: { week } }));
    };
    vi.setSystemTime(new Date(2026, 10, 23, 23, 0, 0));
    quiet(22, 7);
    await mount(true);
    act(() => { notify('Falló algo de noche', 'error'); });
    await flush();
    expect(api.suggestIdea).not.toHaveBeenCalled();

    quiet(8, 12);
    act(() => { notify('Falló otra cosa', 'error'); });
    await flush();
    expect(triggers()).toEqual(['error']);
  });

  it('prendido: un aviso de error le hace buscar una idea, que espera cerrada', async () => {
    await mount(true);
    act(() => { notify('Clone falló: repo no encontrado', 'error'); });
    await flush();

    expect(triggers()).toEqual(['error']);
    expect(observerState()).toMatchObject({ phase: 'ready', open: false });
  });

  it('un error que ya estaba en pantalla al abrir la app no cuenta como nuevo', async () => {
    // Ya se sabía prendido (lo dejó el puesto de Modelos): el error viejo está ahí al montar.
    setObserverEnabled(true);
    act(() => { notify('Error viejo', 'error'); });
    await mount(true);
    await flush();
    expect(api.suggestIdea).not.toHaveBeenCalled();
  });

  it('los avisos que no son de error no lo disparan', async () => {
    await mount(true);
    act(() => { notify('Guardado', 'success'); });
    await flush();
    expect(api.suggestIdea).not.toHaveBeenCalled();
  });

  it('una corrida del Equipo que falla mientras mirás también lo dispara', async () => {
    const view = await mount(true);
    view.rerender(<Probe section="Editor" run={{ id: 'r1', status: 'running' }} />);
    view.rerender(<Probe section="Editor" run={{ id: 'r1', status: 'failed' }} />);
    await flush();
    expect(triggers()).toEqual(['error']);

    // La misma corrida fallida se vuelve a dibujar mil veces: no es un fallo nuevo.
    act(() => dismissObserver());
    await act(async () => { await vi.advanceTimersByTimeAsync(6 * MIN); });
    view.rerender(<Probe section="Editor" run={{ id: 'r1', status: 'failed' }} />);
    await flush();
    expect(triggers()).toEqual(['error']);
  });

  it('una corrida que ya estaba fallida al cargarse, o que se cambia por otra fallida, no', async () => {
    const view = await mount(true);
    view.rerender(<Probe section="Editor" run={{ id: 'r1', status: 'failed' }} />);
    view.rerender(<Probe section="Editor" run={{ id: 'r2', status: 'running' }} />);
    view.rerender(<Probe section="Editor" run={{ id: 'r3', status: 'failed' }} />);
    await flush();
    expect(api.suggestIdea).not.toHaveBeenCalled();
  });

  // "Te trabaste": un rato en la misma sección, y todavía estás ahí.
  it('tras el rato configurado en la misma sección, si seguís ahí, mira', async () => {
    await mount(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(3.5 * MIN); });
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(MIN); });
    expect(triggers()).toEqual(['stuck']);
  });

  it('si no tocaste nada en ese rato no estás trabada: te fuiste', async () => {
    await mount(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(10 * MIN); });
    expect(api.suggestIdea).not.toHaveBeenCalled();
  });

  it('entre dos ideas espera el tiempo configurado', async () => {
    await mount(true);
    act(() => { notify('Error uno', 'error'); });
    await flush();
    act(() => dismissObserver());
    act(() => { notify('Error dos', 'error'); });
    await flush();
    expect(triggers()).toEqual(['error']);

    await act(async () => { await vi.advanceTimersByTimeAsync(5 * MIN); });
    act(() => { notify('Error tres', 'error'); });
    await flush();
    expect(triggers().filter((t) => t === 'error')).toHaveLength(2);
  });

  it('dos ideas descartadas seguidas lo callan en esa sección; cambiar de sección lo destraba', async () => {
    saveBrakes({ cooldownMin: 1, stuckMin: 30 });
    const view = await mount(true);
    for (const message of ['Error uno', 'Error dos']) {
      act(() => { notify(message, 'error'); });
      await flush();
      act(() => dismissObserver());
      await act(async () => { await vi.advanceTimersByTimeAsync(MIN); });
    }
    expect(triggers()).toHaveLength(2);

    act(() => { notify('Error tres', 'error'); });
    await flush();
    expect(triggers()).toHaveLength(2);

    view.rerender(<Probe section="Chat" />);
    act(() => { notify('Error cuatro', 'error'); });
    await flush();
    expect(triggers()).toHaveLength(3);
  });

  it('abrir la idea corta la racha: no cuenta como descarte', async () => {
    saveBrakes({ cooldownMin: 1, stuckMin: 30 });
    await mount(true);
    for (const message of ['Error uno', 'Error dos', 'Error tres']) {
      act(() => { notify(message, 'error'); });
      await flush();
      act(() => openIdea());
      act(() => dismissObserver());
      await act(async () => { await vi.advanceTimersByTimeAsync(MIN); });
    }
    expect(triggers()).toHaveLength(3);
  });
});
