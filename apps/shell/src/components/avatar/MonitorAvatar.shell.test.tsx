// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const loadAtlas = vi.hoisted(() => vi.fn((_src?: string) => new Promise<never>(() => {})));
vi.mock('./atlas', () => ({ loadAtlas, drawFrames: vi.fn() }));

import { MonitorAvatar } from './MonitorAvatar';

afterEach(() => {
  cleanup();
  loadAtlas.mockClear();
});

describe('MonitorAvatar: color de carcasa', () => {
  it('sin elegir carga la hoja crema de siempre', () => {
    render(<MonitorAvatar eyeStyle="daimon" />);
    expect(loadAtlas.mock.calls.map((c) => c[0])).toEqual(['/retro/monitor-atlas.webp']);
  });

  it('al cambiar de color carga la hoja nueva sin remontar el monitor', () => {
    const { container, rerender } = render(<MonitorAvatar eyeStyle="daimon" shellColor="grafito" />);
    const canvas = container.querySelector('canvas');
    rerender(<MonitorAvatar eyeStyle="daimon" shellColor="rosa" />);
    expect(loadAtlas.mock.calls.map((c) => c[0])).toEqual([
      '/retro/monitor-atlas-grafito.webp',
      '/retro/monitor-atlas-rosa.webp',
    ]);
    expect(container.querySelector('canvas')).toBe(canvas);
    expect(container.querySelector('[data-shell-color]')?.getAttribute('data-shell-color')).toBe('rosa');
  });

  it('cambiar de ojos no vuelve a cargar la carcasa', () => {
    const { rerender } = render(<MonitorAvatar eyeStyle="daimon" shellColor="azul" />);
    rerender(<MonitorAvatar eyeStyle="ada" shellColor="azul" />);
    expect(loadAtlas).toHaveBeenCalledTimes(1);
  });
});
