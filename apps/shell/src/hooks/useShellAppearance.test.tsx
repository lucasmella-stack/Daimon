// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';



import { systemAccentHue } from '../app/screenColor';
import { EYE_STYLE_PALETTES, eyeStyleHue, type EyeStyleId } from '../components/avatar/eyes';
import { SCREEN_BASE_HUE } from '../app/screenColor';
import { DEFAULT_SETTINGS } from './useDaimonSettings';
import { useShellAppearance } from './useShellAppearance';

afterEach(() => {
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('data-ui-tint');
});

describe('useShellAppearance: tamaño de letra', () => {
  const press = (init: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  const lastUpdate = (setSettings: ReturnType<typeof vi.fn>, current = DEFAULT_SETTINGS) => {
    const update = setSettings.mock.calls.at(-1)![0] as (s: typeof DEFAULT_SETTINGS) => typeof DEFAULT_SETTINGS;
    return update(current).fontScale;
  };

  it('agranda toda la interfaz desde la raíz', () => {
    renderHook(() => useShellAppearance({ ...DEFAULT_SETTINGS, fontScale: 125 }, vi.fn()));
    expect(document.documentElement.style.fontSize).toBe('125%');
  });

  it('Ctrl + sube, Ctrl - baja y Ctrl 0 vuelve al normal', () => {
    const setSettings = vi.fn();
    const { unmount } = renderHook(() => useShellAppearance(DEFAULT_SETTINGS, setSettings));

    press({ key: '+', ctrlKey: true, shiftKey: true });
    expect(lastUpdate(setSettings)).toBe(110);
    press({ key: '=', ctrlKey: true });
    expect(lastUpdate(setSettings)).toBe(110);
    press({ key: '-', ctrlKey: true });
    expect(lastUpdate(setSettings)).toBe(90);
    press({ key: '0', ctrlKey: true });
    expect(lastUpdate(setSettings, { ...DEFAULT_SETTINGS, fontScale: 150 })).toBe(100);
    unmount();
  });

  it('sin Ctrl, esas teclas son del que está escribiendo', () => {
    const setSettings = vi.fn();
    const { unmount } = renderHook(() => useShellAppearance(DEFAULT_SETTINGS, setSettings));
    press({ key: '+' });
    press({ key: '-', altKey: true, ctrlKey: true });
    expect(setSettings).not.toHaveBeenCalled();
    unmount();
  });
});

describe('useShellAppearance', () => {
  it('los ojos llevan el color del personaje y la interfaz el suyo, sin pisarse', () => {
    const { rerender } = renderHook(({ eyeStyle }: { eyeStyle: EyeStyleId }) =>
      useShellAppearance({ ...DEFAULT_SETTINGS, eyeStyle, uiHue: 246 }, vi.fn()), {
      initialProps: { eyeStyle: 'ada' as EyeStyleId },
    });
    const root = document.documentElement.style;

    expect(root.getPropertyValue('--color-crt-eye-glow')).toBe(EYE_STYLE_PALETTES.ada.glow);
    expect(root.getPropertyValue('--accent-hue')).toBe(String(systemAccentHue(246)));

    rerender({ eyeStyle: 'marvin' });
    expect(root.getPropertyValue('--color-crt-eye-glow')).toBe(EYE_STYLE_PALETTES.marvin.glow);
  });

  it('blanco y negro marca la raíz para volver a los grises originales, y elegir un color la desmarca', () => {
    const { rerender } = renderHook(({ uiHue }: { uiHue: number | null }) =>
      useShellAppearance({ ...DEFAULT_SETTINGS, uiHue }, vi.fn()), { initialProps: { uiHue: null as number | null } });
    expect(document.documentElement.getAttribute('data-ui-tint')).toBe('none');

    rerender({ uiHue: 246 });
    expect(document.documentElement.hasAttribute('data-ui-tint')).toBe(false);
    expect(document.documentElement.style.getPropertyValue('--accent-hue')).toBe(String(systemAccentHue(246)));

    rerender({ uiHue: null });
    expect(document.documentElement.style.getPropertyValue('--accent-hue')).toBe('');
  });

  it('el tono de las pantallitas es el del personaje, no el viejo', () => {
    renderHook(() => useShellAppearance({ ...DEFAULT_SETTINGS, eyeStyle: 'marvin' }, vi.fn()));
    const hue = eyeStyleHue('marvin');
    expect(document.documentElement.style.getPropertyValue('--screen-hue')).toBe(String(hue));
    expect(document.documentElement.style.getPropertyValue('--screen-rotation')).toBe(String((hue - SCREEN_BASE_HUE + 360) % 360));
  });
});
