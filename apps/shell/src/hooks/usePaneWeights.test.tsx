// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

import { usePaneWeights } from './usePaneWeights';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('usePaneWeights', () => {
  it('un valor guardado que no es JSON avisa y reparte parejo, sin romper el editor', () => {
    localStorage.setItem('daimon.editor.pane-weights', '{roto');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = renderHook(() => usePaneWeights(['browser', 'terminal']));
    expect(result.current.weights).toEqual({});
    expect(warn).toHaveBeenCalled();
  });

  it('un peso guardado en cero no traba la ventana: se ignora', () => {
    localStorage.setItem('daimon.editor.pane-weights', JSON.stringify({ browser: 0, terminal: 2 }));
    const { result } = renderHook(() => usePaneWeights(['browser', 'terminal']));
    expect(result.current.weights).toEqual({ terminal: 2 });
  });

  it('si el sistema cancela el puntero, el arrastre termina y el cursor vuelve', () => {
    const { result } = renderHook(() => usePaneWeights(['browser', 'terminal']));
    const down = { preventDefault() {}, clientY: 100 } as unknown as React.PointerEvent;
    act(() => result.current.startDrag(down, 'browser', 'terminal', null));
    expect(result.current.dragging).toBe('browser:terminal');
    expect(document.body.style.cursor).toBe('row-resize');

    act(() => {
      window.dispatchEvent(new Event('pointercancel'));
    });
    expect(result.current.dragging).toBeNull();
    expect(document.body.style.cursor).toBe('');
  });
});
