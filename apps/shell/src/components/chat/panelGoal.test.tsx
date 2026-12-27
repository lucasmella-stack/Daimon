// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';

import { newPanelGoal, usePanelGoal, type PanelGoal } from './panelGoal';

afterEach(cleanup);

describe('usePanelGoal', () => {
  it('corre cada pedido nuevo del input del chat, aunque el texto se repita', () => {
    const run = vi.fn();
    const { rerender } = renderHook(({ goal, busy }) => usePanelGoal(goal, 'browser', busy, run), {
      initialProps: { goal: { text: 'abrí el diario', id: 1, panel: 'browser' } as PanelGoal | undefined, busy: false },
    });
    expect(run).toHaveBeenLastCalledWith('abrí el diario');
    rerender({ goal: { text: 'abrí el diario', id: 2, panel: 'browser' }, busy: false });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('si el panel está trabajando, el pedido espera y corre al terminar: no se pierde', () => {
    const run = vi.fn();
    const { rerender } = renderHook(({ goal, busy }) => usePanelGoal(goal, 'browser', busy, run), {
      initialProps: { goal: { text: 'primero', id: 1, panel: 'browser' } as PanelGoal | undefined, busy: false },
    });
    rerender({ goal: { text: 'segundo', id: 2, panel: 'browser' }, busy: true });
    expect(run).toHaveBeenCalledTimes(1);
    rerender({ goal: { text: 'segundo', id: 2, panel: 'browser' }, busy: false });
    expect(run).toHaveBeenLastCalledWith('segundo');
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('volver a renderizar con el mismo pedido no lo repite', () => {
    const run = vi.fn();
    const goal: PanelGoal = { text: 'uno', id: 1, panel: 'browser' };
    const { rerender } = renderHook(({ busy }) => usePanelGoal(goal, 'browser', busy, run), { initialProps: { busy: false } });
    rerender({ busy: true });
    rerender({ busy: false });
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('usePanelGoal: cada pedido es de su panel y ninguno se pierde', () => {
  it('un panel no corre el pedido que era para otro (el del navegador no salta a la compu)', () => {
    const run = vi.fn();
    renderHook(() => usePanelGoal({ text: 'abrí el banco', id: 1, panel: 'browser' }, 'computer', false, run));
    expect(run).not.toHaveBeenCalled();
  });

  it('dos pedidos mientras trabaja: corren los dos, en orden', () => {
    const run = vi.fn();
    const { rerender } = renderHook(({ goal, busy }) => usePanelGoal(goal, 'browser', busy, run), {
      initialProps: { goal: { text: 'uno', id: 1, panel: 'browser' } as PanelGoal, busy: false },
    });
    rerender({ goal: { text: 'dos', id: 2, panel: 'browser' }, busy: true });
    rerender({ goal: { text: 'tres', id: 3, panel: 'browser' }, busy: true });
    rerender({ goal: { text: 'tres', id: 3, panel: 'browser' }, busy: false });
    rerender({ goal: { text: 'tres', id: 3, panel: 'browser' }, busy: true });
    rerender({ goal: { text: 'tres', id: 3, panel: 'browser' }, busy: false });
    expect(run.mock.calls.map((c) => c[0])).toEqual(['uno', 'dos', 'tres']);
  });

  it('dos pedidos en el mismo milisegundo tienen ids distintos', () => {
    expect(newPanelGoal('a', 'code').id).not.toBe(newPanelGoal('a', 'code').id);
  });
});
