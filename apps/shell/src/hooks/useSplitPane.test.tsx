// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

import { useSplitPane } from './useSplitPane';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('useSplitPane', () => {
  it('si el sistema cancela el puntero, el arrastre termina y el cursor vuelve', () => {
    const { result } = renderHook(() =>
      useSplitPane({ storageKey: 'test.split', defaultSize: 50, min: 10, max: 90 }),
    );
    const down = { preventDefault() {}, clientX: 10, clientY: 10 } as unknown as React.PointerEvent;
    act(() => result.current.startDrag(down, null));
    expect(result.current.isDragging).toBe(true);
    expect(document.body.style.cursor).toBe('col-resize');
    expect(document.body.style.userSelect).toBe('none');

    act(() => {
      window.dispatchEvent(new Event('pointercancel'));
    });

    expect(result.current.isDragging).toBe(false);
    expect(document.body.style.cursor).toBe('');
    expect(document.body.style.userSelect).toBe('');
  });

  it('tras cancelar el puntero, mover el mouse ya no redimensiona el panel', () => {
    const { result } = renderHook(() =>
      useSplitPane({ storageKey: 'test.split', defaultSize: 50, min: 10, max: 90 }),
    );
    const down = { preventDefault() {}, clientX: 10, clientY: 10 } as unknown as React.PointerEvent;
    act(() => result.current.startDrag(down, null));

    act(() => {
      window.dispatchEvent(new Event('pointercancel'));
    });
    const sizeAfterCancel = result.current.size;

    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 80, clientY: 80 }));
    });

    expect(result.current.size).toBe(sizeAfterCancel);
  });
});
