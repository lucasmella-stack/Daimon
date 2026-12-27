// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';

import { notify } from '../app/notify';
import { announceChosenModels } from '../app/chosenModels';
import { useProviderModels } from './useProviderModels';

vi.mock('../app/notify', () => ({ notify: vi.fn() }));

const answer = (models: string[], extra: object = {}) =>
  new Response(JSON.stringify({ provider: 'deepseek', models, source: 'provider', ...extra }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.mocked(notify).mockClear();
  localStorage.clear();
});

describe('useProviderModels', () => {
  it('al cambiar de proveedor no queda la lista del anterior mientras llega la nueva', async () => {
    let answerZhipu: (r: Response) => void = () => {};
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ provider: 'deepseek', models: ['deepseek-flash'], source: 'provider' })))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { answerZhipu = resolve; }));
    const { result, rerender } = renderHook(({ provider }) => useProviderModels(true, provider), {
      initialProps: { provider: 'deepseek' },
    });
    await waitFor(() => expect(result.current?.provider).toBe('deepseek'));

    rerender({ provider: 'zhipu' });
    await waitFor(() => expect(result.current).toBeNull());

    answerZhipu(new Response(JSON.stringify({ provider: 'zhipu', models: ['glm-5.2'], source: 'provider' })));
    await waitFor(() => expect(result.current?.models).toEqual(['glm-5.2']));
  });

  it('la primera vez aprende la lista sin avisar; un modelo que aparece después se avisa una sola vez', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(answer(['deepseek-flash']))
      .mockResolvedValueOnce(answer(['deepseek-flash', 'deepseek-x'], { names: { 'deepseek-x': 'DeepSeek X 1101' } }))
      .mockResolvedValueOnce(answer(['deepseek-flash', 'deepseek-x']));
    const first = renderHook(() => useProviderModels(true, 'deepseek'));
    await waitFor(() => expect(first.result.current?.models).toEqual(['deepseek-flash']));
    expect(notify).not.toHaveBeenCalled();
    first.unmount();

    const second = renderHook(() => useProviderModels(true, 'deepseek'));
    await waitFor(() => expect(second.result.current?.models).toHaveLength(2));
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(vi.mocked(notify).mock.calls[0]![0]).toContain('DeepSeek X 1101');
    second.unmount();

    const third = renderHook(() => useProviderModels(true, 'deepseek'));
    await waitFor(() => expect(third.result.current?.models).toHaveLength(2));
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('la tabla escrita a mano no cuenta como novedad', async () => {
    localStorage.setItem('daimon.models-seen.deepseek', JSON.stringify(['deepseek-flash']));
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(answer(['deepseek-flash', 'viejo'], { source: 'preset' }));
    const { result } = renderHook(() => useProviderModels(true, 'deepseek'));
    await waitFor(() => expect(result.current?.source).toBe('preset'));
    expect(notify).not.toHaveBeenCalled();
  });

  it('al volver a la ventana pregunta de nuevo sin borrar la lista: una app abierta días no se queda atrás', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(answer(['deepseek-flash']))
      .mockResolvedValueOnce(answer(['deepseek-flash', 'deepseek-x']));
    const { result } = renderHook(() => useProviderModels(true, 'deepseek', 0));
    await waitFor(() => expect(result.current?.models).toHaveLength(1));

    window.dispatchEvent(new Event('focus'));

    await waitFor(() => expect(result.current?.models).toHaveLength(2));
  });

  // 16/12: los modelos del selector se eligen también pidiéndoselo a Daimon. Abrir el selector o
  // tildar en la cajita avisa, y la lista se vuelve a pedir sin esperar diez minutos.
  it('cuando se eligen modelos, la lista se vuelve a pedir', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(answer(['deepseek-flash'], { chosen: true }))
      .mockResolvedValueOnce(answer(['deepseek-flash', 'deepseek-v4-pro'], { chosen: true }));
    const { result } = renderHook(() => useProviderModels(true, 'deepseek'));
    await waitFor(() => expect(result.current?.models).toEqual(['deepseek-flash']));

    announceChosenModels();
    await waitFor(() => expect(result.current?.models).toEqual(['deepseek-flash', 'deepseek-v4-pro']));
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    // Un modelo que la persona tildó no es una novedad del proveedor: no se avisa.
    expect(notify).not.toHaveBeenCalled();
  });
});
