// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { STATE_SEQUENCES } from './eyes';
import { useExpressionCycle } from './useExpressionCycle';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useExpressionCycle', () => {
  it('recorre la ronda del estado respetando cuánto dura cada paso, y vuelve a empezar', () => {
    const steps = STATE_SEQUENCES.speaking;
    const { result } = renderHook(() => useExpressionCycle('speaking'));
    expect(result.current).toBe(steps[0]!.expression);

    for (let i = 1; i <= steps.length; i++) {
      act(() => {
        vi.advanceTimersByTime(steps[i - 1]!.holdMs);
      });
      expect(result.current).toBe(steps[i % steps.length]!.expression);
    }
  });

  it('al cambiar de estado arranca la ronda nueva desde el principio', () => {
    const { result, rerender } = renderHook(({ state }) => useExpressionCycle(state), {
      initialProps: { state: 'idle' as const as 'idle' | 'thinking' },
    });
    act(() => {
      vi.advanceTimersByTime(STATE_SEQUENCES.idle[0]!.holdMs);
    });
    rerender({ state: 'thinking' });
    expect(result.current).toBe(STATE_SEQUENCES.thinking[0]!.expression);
  });

  it('con movimiento reducido se queda en neutral', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce') }));
    const { result } = renderHook(() => useExpressionCycle('speaking'));
    expect(result.current).toBe('neutral');
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(result.current).toBe('neutral');
  });
});
