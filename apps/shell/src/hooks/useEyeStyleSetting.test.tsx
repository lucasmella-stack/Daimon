// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EYE_STYLE_CHANGED_EVENT, SETTINGS_STORAGE_KEY } from '../app/identity';
import { logger } from '../app/logger';
import { readEyeStyle, readShellColor, useEyeStyleSetting, useShellColorSetting } from './useEyeStyleSetting';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const save = (value: unknown) => localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ eyeStyle: value }));

describe('useEyeStyleSetting', () => {
  it('sin ajustes, o con un id que no existe, son los ojos de daimon', () => {
    expect(readEyeStyle()).toBe('daimon');
    save('freddy');
    expect(readEyeStyle()).toBe('daimon');
  });

  it('se entera del cambio en esta ventana y en otra', () => {
    save('marvin');
    const { result } = renderHook(() => useEyeStyleSetting());
    expect(result.current).toBe('marvin');

    save('ada');
    act(() => {
      window.dispatchEvent(new Event(EYE_STYLE_CHANGED_EVENT));
    });
    expect(result.current).toBe('ada');

    save('daimon');
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: SETTINGS_STORAGE_KEY }));
    });
    expect(result.current).toBe('daimon');
  });

  it('con ajustes rotos vuelve a daimon y lo avisa, no en silencio', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    localStorage.setItem(SETTINGS_STORAGE_KEY, '{roto');
    expect(readEyeStyle()).toBe('daimon');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('useShellColorSetting', () => {
  const saveShell = (value: unknown) =>
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ shellColor: value }));

  it('sin ajustes, o con un color que no existe, es la crema', () => {
    expect(readShellColor()).toBe('crema');
    saveShell('fucsia');
    expect(readShellColor()).toBe('crema');
  });

  it('se entera del cambio en esta ventana y en otra', () => {
    saveShell('grafito');
    const { result } = renderHook(() => useShellColorSetting());
    expect(result.current).toBe('grafito');

    saveShell('rosa');
    act(() => {
      window.dispatchEvent(new Event(EYE_STYLE_CHANGED_EVENT));
    });
    expect(result.current).toBe('rosa');

    saveShell('azul');
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: SETTINGS_STORAGE_KEY }));
    });
    expect(result.current).toBe('azul');
  });

  it('con ajustes rotos vuelve a la crema y lo avisa', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    localStorage.setItem(SETTINGS_STORAGE_KEY, '{roto');
    expect(readShellColor()).toBe('crema');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
