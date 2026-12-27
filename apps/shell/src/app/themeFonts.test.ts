// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { prefetchSkinFonts, SKIN_FONT_FACES } from './themeFonts';

const now = (callback: () => void) => callback();
const AURO = SKIN_FONT_FACES.auro ?? [];

afterEach(() => {
  Reflect.deleteProperty(document, 'fonts');
});

describe('prefetchSkinFonts', () => {
  it('carga todas las caras de los skins, en el momento que le da el planificador', async () => {
    const load = vi.fn(async (_face: string) => []);
    Object.defineProperty(document, 'fonts', { value: { load }, configurable: true });
    const scheduled: Array<() => void> = [];

    const done = prefetchSkinFonts((callback) => scheduled.push(callback));
    expect(load).not.toHaveBeenCalled();
    expect(scheduled).toHaveLength(1);
    scheduled[0]?.();
    await done;

    expect(load.mock.calls.map(([face]) => face)).toEqual([...AURO]);
  });

  it('una fuente que no carga no rompe: termina igual', async () => {
    const load = vi.fn(async (face: string) => {
      if (face.includes('900')) throw new Error('404');
      return [];
    });
    Object.defineProperty(document, 'fonts', { value: { load }, configurable: true });

    await expect(prefetchSkinFonts(now)).resolves.toBeUndefined();
    expect(load).toHaveBeenCalledTimes(AURO.length);
  });

  it('sin document.fonts no hace nada', async () => {
    await expect(prefetchSkinFonts(now)).resolves.toBeUndefined();
  });

  it('usa requestIdleCallback llamándolo sobre window (suelto, WebKit tira Illegal invocation)', async () => {
    const load = vi.fn(async (_face: string) => []);
    Object.defineProperty(document, 'fonts', { value: { load }, configurable: true });
    const idle = vi.fn(function (this: unknown, callback: () => void) {
      if (this !== window) throw new TypeError('Illegal invocation');
      callback();
      return 1;
    });
    Object.defineProperty(window, 'requestIdleCallback', { value: idle, configurable: true });

    await prefetchSkinFonts();

    expect(idle).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(AURO.length);
    Reflect.deleteProperty(window, 'requestIdleCallback');
  });
});
