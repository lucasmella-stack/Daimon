// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { logger } from './logger';
import { invisibleCover, stallOf, watchStalls } from './stallWatch';

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function cover(opacity: string, size: { width: number; height: number }) {
  const layer = document.createElement('div');
  layer.className = 'fixed inset-0 z-50';
  layer.style.opacity = opacity;
  layer.getBoundingClientRect = () =>
    ({ top: 0, left: 0, width: size.width, height: size.height, right: size.width, bottom: size.height }) as DOMRect;
  const inner = document.createElement('span');
  layer.appendChild(inner);
  document.body.appendChild(layer);
  return { layer, inner };
}

const full = { width: window.innerWidth, height: window.innerHeight };

describe('stallOf', () => {
  it('un tick a tiempo no es un tirón', () => {
    expect(stallOf(1_040, true)).toBeNull();
  });

  it('con la ventana a la vista, un hueco largo es lo que se atrasó', () => {
    expect(stallOf(3_500, true)).toBe(2_500);
  });

  it('con la ventana tapada no cuenta: WebKitGTK frena los temporizadores', () => {
    expect(stallOf(30_000, false)).toBeNull();
  });
});

describe('invisibleCover', () => {
  it('encuentra la capa casi transparente que tapa la ventana bajo el clic', () => {
    const { layer, inner } = cover('0', full);
    expect(invisibleCover(inner, window)).toBe(layer);
  });

  it('una capa visible no es sospechosa', () => {
    const { inner } = cover('1', full);
    expect(invisibleCover(inner, window)).toBeNull();
  });

  it('algo invisible y chico tampoco: no tapa la ventana', () => {
    const { inner } = cover('0', { width: 20, height: 20 });
    expect(invisibleCover(inner, window)).toBeNull();
  });
});

describe('watchStalls', () => {
  it('deja en el registro el clic que cayó en una capa invisible', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const stop = watchStalls({ where: 'session' });
    const { inner } = cover('0.01', full);
    inner.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    stop();
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]![0])).toContain('[daimon:session] un clic cayó en una capa invisible');
    expect(String(warn.mock.calls[0]![0])).toContain('div.fixed.inset-0');
  });

  it('avisa una sola vez por capa: el que hace clic y clic no inunda el registro', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const stop = watchStalls();
    const { inner } = cover('0', full);
    inner.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    inner.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    stop();
    expect(warn).toHaveBeenCalledOnce();
  });

  it('al volver a verse la ventana mide desde ahí: un tirón justo después se avisa', () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    let state: DocumentVisibilityState = 'hidden';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state);
    let now = 0;
    const stop = watchStalls({ now: () => now });
    now = 60_000;
    state = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    now = 64_000;
    vi.advanceTimersByTime(1_000);
    stop();
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]![0])).toContain('al menos 3.0 s');
  });

  it('deja en el registro cuánto estuvo trabada la página', () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    let now = 0;
    const stop = watchStalls({ now: () => now });
    now = 1_000;
    vi.advanceTimersByTime(1_000);
    expect(warn).not.toHaveBeenCalled();
    now = 5_200;
    vi.advanceTimersByTime(1_000);
    stop();
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]![0])).toContain('[daimon:main] la página estuvo trabada al menos 3.2 s');
  });
});
