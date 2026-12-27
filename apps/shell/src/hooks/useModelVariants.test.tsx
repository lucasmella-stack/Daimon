// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';

import { clearVariantCache, useModelVariants } from './useModelVariants';

afterEach(() => {
  cleanup();
  clearVariantCache();
  vi.restoreAllMocks();
});

describe('useModelVariants', () => {
  it('al cambiar a un modelo que todavía no contestó no quedan las variantes del anterior', async () => {
    let answerB: (response: Response) => void = () => {};
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const id = new URL(String(input)).searchParams.get('model');
      if (id === 'a') return new Response(JSON.stringify({ variants: ['low', 'high'] }), { status: 200 });
      return new Promise<Response>((resolve) => {
        answerB = resolve;
      });
    });
    const { result, rerender } = renderHook(({ id }) => useModelVariants(id), { initialProps: { id: 'a' } });
    await waitFor(() => expect(result.current).toEqual(['low', 'high']));

    rerender({ id: 'b' });
    await waitFor(() => expect(result.current).toEqual([]));

    answerB(new Response(JSON.stringify({ variants: ['max'] }), { status: 200 }));
    await waitFor(() => expect(result.current).toEqual(['max']));
  });
});
