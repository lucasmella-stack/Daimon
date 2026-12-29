// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useDaimonSettings } from './useDaimonSettings';
import { useModelSelection } from './useModelSelection';
import { readProgramSelected, saveProgramSelected } from '../app/programChoice';
import { useHost, type HostState } from './useHost';

afterEach(() => { cleanup(); localStorage.clear(); });

function localHost(primary: string, ready = true): HostState {
  return { online: true, health: {
    status: 'ok', hardware: { gpu_name: null, vram_gb: 0, ram_gb: 32, cpu_cores: 6, free_disk_gb: 50, has_cuda: false },
    local_backend: 'llama-server', local_backend_status: 'test', cloud_backend: null,
    local_team: { ready, primary, helper: 'daimon-helper', mode: 'bounded-helper', speculation: false },
  }, recommendation: null, policy: null, cloud: null, localModels: null, setMode: vi.fn(),
  selectLocalModel: vi.fn(async () => null), refresh: vi.fn() };
}

function localEntry(host: HostState) {
  const { result, rerender } = renderHook(({ current }) => {
    const [settings, setSettings] = useDaimonSettings();
    return useModelSelection({ settings, setSettings, host: current });
  }, { initialProps: { current: host } });
  const local = () => result.current.chatModels.find((m) => m.provider === 'local');
  return { result, rerender, local };
}

it('el modelo local se llama como el que sirve el host, con Daimon encima', () => {
  const { result, rerender, local } = localEntry(localHost('qwen3-vl-30b'));
  expect(local()?.label).toBe('Qwen3-VL 30B + Daimon');
  // Lo que se pide es el default (Gemma), aunque el host sirva otro.
  expect(result.current.requestModelId).toBe('gemma4-e4b');

  rerender({ current: localHost('gemma4-e4b') });
  expect(local()?.label).toBe('Gemma 4 E4B + Daimon');
  expect(local()?.brand).toBe('google');
  expect(local()?.description).toMatch(/Gemma 4 E4B/);
  // Lo que se pide no cambia: llama.cpp sirve lo que tiene cargado.
  expect(result.current.requestModelId).toBe('gemma4-e4b');
});

it('sin equipo local, nombra el modelo que el host leyó de llama-server', () => {
  const base = localHost('qwen3-vl-30b');
  const host = { ...base, health: { ...base.health!, local_team: null, local_model: { ready: true, served: 'gemma4-e4b' } } } as HostState;
  const { local } = localEntry(host);
  expect(local()?.label).toBe('Gemma 4 E4B + Daimon');
  expect(local()?.brand).toBe('google');
});

it('un modelo local que no conoce se muestra por su alias', () => {
  const { local } = localEntry(localHost('mi-modelo-raro'));
  expect(local()?.label).toBe('mi-modelo-raro + Daimon');
});

it('sin el equipo local listo no promete Daimon', () => {
  const { local } = localEntry(localHost('gemma4-e4b', false));
  expect(local()?.label).not.toMatch(/\+ Daimon/);
});

it('con el modelo local caído dice cuál es y que no responde, no el nombre viejo de Qwen (29/10)', () => {
  const { local } = localEntry(localHost('gemma4-e4b', false));
  expect(local()?.label).toBe('Gemma 4 E4B · no responde');
  expect(local()?.brand).toBe('google');
  expect(local()?.description).toMatch(/no está encendido/);
  expect(local()?.label).not.toMatch(/Qwen/);
});

it('antes de saber qué sirve el host, es «Modelo local» a secas', () => {
  const host = { ...localHost('gemma4-e4b'), online: false, health: null } as HostState;
  const { local } = localEntry(host);
  expect(local()?.label).toBe('Modelo local');
});

it('la lista de Nube trae lo que la API del proveedor ofrece hoy, no la tabla vieja', async () => {
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith('/v1/cloud/models')) {
      return new Response(JSON.stringify({ provider: 'deepseek', models: ['deepseek-flash', 'deepseek-v4-pro'], source: 'provider' }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  });
  const host: HostState = {
    online: true,
    health: {
      status: 'ok', hardware: { gpu_name: null, vram_gb: 0, ram_gb: 32, cpu_cores: 6, free_disk_gb: 50, has_cuda: false },
      local_backend: 'llama-server', local_backend_status: 'test', cloud_backend: 'openai-compat',
    },
    recommendation: null, policy: null,
    cloud: { configured: true, backend: 'openai-compat', provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-v4-pro', keyConfigured: true, maxTokensParam: 'max_tokens' },
    localModels: null, setMode: vi.fn(), selectLocalModel: vi.fn(async () => null), refresh: vi.fn(),
  };
  const { result } = renderHook(() => {
    const [settings, setSettings] = useDaimonSettings();
    return useModelSelection({ settings, setSettings, host });
  });

  await vi.waitFor(() => expect(result.current.chatModels.some((m) => m.id === 'deepseek-flash')).toBe(true));
  const deepseek = result.current.chatModels.filter((m) => m.provider === 'cloud' && m.requiredKey === 'deepseek');
  expect(deepseek.map((m) => m.id)).toEqual(['deepseek-flash', 'deepseek-v4-pro']);
  fetchSpy.mockRestore();
});

// 28/12/2026: la ventana abre antes que el motor, y lo que se mandaba en esos segundos salía «local» aunque
// estuviera elegida la nube (y aunque no hubiera ningún modelo local).
describe('la ventana abre antes que el motor', () => {
  afterEach(() => vi.restoreAllMocks());

  /** Un motor con una nube conectada; `off()` lo apaga. */
  function engine() {
    const answers: Record<string, unknown> = {
      '/health': localHost('gemma4-e4b').health,
      '/v1/recommend': {},
      '/v1/policy': { mode: 'local_only' },
      '/v1/cloud': { configured: true, backend: 'openai-compat', provider: 'deepseek', base_url: 'https://api.deepseek.com/v1',
        model: 'deepseek-flash', key_configured: true, max_tokens_param: 'max_tokens' },
      '/v1/cloud/models': { provider: 'deepseek', models: ['deepseek-flash', 'deepseek-nuevo'], source: 'provider' },
    };
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const answer = answers[new URL(String(input)).pathname];
      return answer ? new Response(JSON.stringify(answer)) : new Response('{}', { status: 404 });
    });
    return { answers, off: () => spy.mockRejectedValue(new TypeError('Load failed')) };
  }

  const open = () => renderHook(() => {
    const host = useHost();
    const [settings, setSettings] = useDaimonSettings();
    const { modelMode, selectedCloudModelId, canUseRemoteModels, ...models } = useModelSelection({ settings, setSettings, host });
    return { host, models, chosen: { modelMode, selectedCloudModelId, canUseRemoteModels } };
  });

  it('abre con la nube y el modelo que estaban elegidos', async () => {
    const { answers, off } = engine();
    answers['/v1/policy'] = { mode: 'cloud_always' };
    const before = open();
    await waitFor(() => expect(before.result.current.models.chatModels.some((model) => model.id === 'deepseek-nuevo')).toBe(true));
    act(() => before.result.current.models.handleSelectCloudModel('deepseek-nuevo'));
    before.unmount();

    off();
    const { result } = open();
    const asLeft = { modelMode: 'cloud', selectedCloudModelId: 'deepseek-nuevo', canUseRemoteModels: true };
    expect(result.current.chosen).toEqual(asLeft);
    await act(async () => {});
    expect(result.current.chosen).toEqual(asLeft);
  });

  it('el modo que se cambió desde el teléfono vale más que el que guardó la ventana', async () => {
    const { answers, off } = engine();
    const before = open();
    await waitFor(() => expect(before.result.current.chosen).toMatchObject({ canUseRemoteModels: true, modelMode: 'local' }));
    answers['/v1/policy'] = { mode: 'cloud_always' };
    act(() => before.result.current.host.refresh());
    await waitFor(() => expect(before.result.current.chosen.modelMode).toBe('cloud'));
    before.unmount();

    off();
    expect(open().result.current.chosen.modelMode).toBe('cloud');
  });
});

// ── Selector Local con llama-server y Ollama (nunca los dos en memoria) ──────

function hostWithLocalModels(active: string, state: 'idle' | 'switching' | 'failed' = 'idle', to: string | null = null): HostState {
  const base = localHost('qwen3-vl-30b');
  return {
    ...base,
    localModels: {
      active,
      provider: active.startsWith('ollama/') ? 'ollama' : 'llama-server',
      switch: { state, from: null, to, reason: state === 'failed' ? 'Ollama no pudo cargar gemma4:e2b' : null, unloaded: [] },
      models: [
        { id: 'gemma4-e4b', label: 'gemma4-e4b', provider: 'llama-server', active: active === 'gemma4-e4b', ready: true,
          loaded: active === 'gemma4-e4b', vision: true, context: 16384, size_bytes: null, size_vram_bytes: null, family: null },
        { id: 'ollama/gemma4:e2b', label: 'gemma4:e2b', provider: 'ollama', active: active === 'ollama/gemma4:e2b', ready: true,
          loaded: active === 'ollama/gemma4:e2b', vision: true, context: active === 'ollama/gemma4:e2b' ? 32768 : null,
          size_bytes: 7_000, size_vram_bytes: active === 'ollama/gemma4:e2b' ? 5_000 : null, family: 'gemma4' },
        { id: 'ollama/phi4-mini:3.8b', label: 'phi4-mini:3.8b', provider: 'ollama', active: false, ready: true,
          loaded: false, vision: false, context: null, size_bytes: 2_500, size_vram_bytes: null, family: 'phi3' },
      ],
    },
  };
}

it('el selector Local lista el modelo de llama-server y los de Ollama', () => {
  const { result } = localEntry(hostWithLocalModels('gemma4-e4b'));
  const locales = result.current.chatModels.filter((m) => m.provider === 'local');
  expect(locales.map((m) => m.id)).toEqual(['gemma4-e4b', 'ollama/gemma4:e2b', 'ollama/phi4-mini:3.8b']);
  expect(locales[0]?.label).toBe('Gemma 4 E4B + Daimon');
  expect(locales[1]?.label).toBe('gemma4:e2b · Ollama');
  expect(locales[1]?.brand).toBe('google');
  expect(locales[1]?.vision).toBe(true);
  expect(locales[2]?.vision).toBe(false);
  expect(result.current.requestModelId).toBe('gemma4-e4b');
});

it('elegir un modelo de Ollama le pide el cambio al host y se pide el activo hasta que cambie', () => {
  const host = hostWithLocalModels('gemma4-e4b');
  const { result } = localEntry(host);
  result.current.handleSelectLocalModel('ollama/gemma4:e2b');
  expect(host.selectLocalModel).toHaveBeenCalledWith('ollama/gemma4:e2b');
  // Lo que se pide es lo que el host tiene activo, no una preferencia que no puede cumplir.
  expect(result.current.requestModelId).toBe('gemma4-e4b');
});

it('elegir el modelo que ya está activo no pide ningún cambio', () => {
  const host = hostWithLocalModels('gemma4-e4b');
  const { result } = localEntry(host);
  result.current.handleSelectLocalModel('gemma4-e4b');
  expect(host.selectLocalModel).not.toHaveBeenCalled();
});

it('durante el cambio se muestra cargando y, al fallar, el motivo', () => {
  const { result, rerender } = localEntry(hostWithLocalModels('gemma4-e4b', 'switching', 'ollama/gemma4:e2b'));
  const gemma = () => result.current.chatModels.find((m) => m.id === 'ollama/gemma4:e2b');
  expect(gemma()?.description).toMatch(/cargando/);
  expect(result.current.requestModelId).toBe('ollama/gemma4:e2b');
  rerender({ current: hostWithLocalModels('gemma4-e4b', 'failed', 'ollama/gemma4:e2b') });
  expect(gemma()?.description).toMatch(/no cargó: Ollama no pudo cargar gemma4:e2b/);
});

it('un modelo de Ollama activo con parte en CPU lo dice', () => {
  const { result } = localEntry(hostWithLocalModels('ollama/gemma4:e2b'));
  const gemma = result.current.chatModels.find((m) => m.id === 'ollama/gemma4:e2b');
  expect(gemma?.label).toBe('gemma4:e2b + Daimon');
  expect(gemma?.description).toMatch(/parte en CPU/);
  expect(gemma?.contextWindow).toBe(32768);
});

// 17/12: «que el Editor arranque con el que quedó último». El Chat y el Editor comparten el
// modelo, pero Claude Code quedaba guardado aparte y sólo lo soltaba el selector del Editor: elegir
// otro modelo en el Chat dejaba al Editor con Claude.
it('elegir un modelo local en el Chat suelta el programa que había quedado en el Editor', () => {
  saveProgramSelected('claude-code:opus');
  const { result } = localEntry(hostWithLocalModels('gemma4-e4b'));
  result.current.handleSelectLocalModel('gemma4-e4b');
  expect(readProgramSelected()).toBeNull();
});

it('elegir un modelo de la nube en el Chat también lo suelta', () => {
  saveProgramSelected('claude-code:opus');
  const { result } = localEntry(hostWithLocalModels('gemma4-e4b'));
  result.current.handleSelectCloudModel('deepseek-flash');
  expect(readProgramSelected()).toBeNull();
});
