// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

import { listModelTags, type ModelTagAssignments } from '../app/modelTagsApi';
import { useModelTags } from './useModelTags';

vi.mock('../app/modelTagsApi', () => ({ listModelTags: vi.fn() }));

const LOCAL: ModelTagAssignments = {
  arquitecto: { target: 'local', model: null, model_ref: 'local' },
  peon: { target: 'local', model: null, model_ref: 'local' },
};

const REASSIGNED: ModelTagAssignments = {
  arquitecto: { target: 'pc_ds', model: 'deepseek-v4-pro', model_ref: 'connection:pc_ds/deepseek-v4-pro' },
  peon: { target: 'local', model: null, model_ref: 'local' },
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('useModelTags', () => {
  it('un fallo no se traga: queda en error y las etiquetas no se pintan', async () => {
    vi.mocked(listModelTags).mockRejectedValue(new Error('host caído'));

    const { result } = renderHook(() => useModelTags());

    // React 19 corre el efecto en otra vuelta: se espera su evidencia, el estado.
    await waitFor(() => expect(result.current.error).toBe('host caído'));
    expect(result.current.tags).toBeNull();
  });

  it('refresh vuelve a leer: una etiqueta reasignada en Cerebro se ve, y el error se limpia', async () => {
    vi.mocked(listModelTags).mockRejectedValueOnce(new Error('host caído'));
    const { result } = renderHook(() => useModelTags());
    await waitFor(() => expect(result.current.error).toBe('host caído'));

    vi.mocked(listModelTags).mockResolvedValueOnce({ tags: LOCAL });
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.tags).toEqual(LOCAL));
    expect(result.current.error).toBeNull();

    vi.mocked(listModelTags).mockResolvedValueOnce({ tags: REASSIGNED });
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.tags).toEqual(REASSIGNED));
    expect(listModelTags).toHaveBeenCalledTimes(3);
  });
});
