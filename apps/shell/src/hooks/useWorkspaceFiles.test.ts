// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { fetchJson } from '../app/http';
import { useWorkspaceFiles } from './useWorkspaceFiles';

vi.mock('../app/http', () => ({ fetchJson: vi.fn() }));

beforeEach(() => {
  vi.mocked(fetchJson).mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('useWorkspaceFiles', () => {
  it('distingue "todavía cargando" de "la carpeta está vacía"', async () => {
    let answer: (value: unknown) => void = () => {};
    vi.mocked(fetchJson).mockReturnValue(new Promise((resolve) => (answer = resolve)) as never);
    const { result } = renderHook(() => useWorkspaceFiles());
    expect(result.current.loaded).toBe(false);
    answer([]);
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.files).toEqual([]);
    expect(result.current.loadError).toBeNull();
  });

  it('si el host no responde, lo dice en vez de quedar cargando', async () => {
    vi.mocked(fetchJson).mockRejectedValue(new Error('Load failed'));
    const { result } = renderHook(() => useWorkspaceFiles());
    await waitFor(() => expect(result.current.loadError).toContain('No me pude conectar'));
    expect(result.current.loaded).toBe(true);
  });
});
