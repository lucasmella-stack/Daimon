// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EYE_STYLE_CHANGED_EVENT, SETTINGS_STORAGE_KEY } from '../app/identity';
import { useDaimonSettings } from './useDaimonSettings';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('el aviso de personaje', () => {
  it('sale cuando cambia el personaje, ya guardado, y no con cualquier ajuste', () => {
    const seen: (string | undefined)[] = [];
    const listener = vi.fn(() => {
      seen.push(JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '{}').eyeStyle);
    });
    window.addEventListener(EYE_STYLE_CHANGED_EVENT, listener);
    const { result } = renderHook(() => useDaimonSettings());
    listener.mockClear();
    seen.length = 0;

    act(() => result.current[1]((s) => ({ ...s, daimonName: 'Otro' })));
    expect(listener).not.toHaveBeenCalled();

    act(() => result.current[1]((s) => ({ ...s, eyeStyle: 'ada' })));
    expect(listener).toHaveBeenCalledTimes(1);
    // Cuando llega el aviso, el valor nuevo ya está en localStorage.
    expect(seen).toEqual(['ada']);
    window.removeEventListener(EYE_STYLE_CHANGED_EVENT, listener);
  });

  it('sale también cuando cambia el color de la carcasa, ya guardado', () => {
    const seen: (string | undefined)[] = [];
    const listener = vi.fn(() => {
      seen.push(JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '{}').shellColor);
    });
    window.addEventListener(EYE_STYLE_CHANGED_EVENT, listener);
    const { result } = renderHook(() => useDaimonSettings());
    listener.mockClear();
    seen.length = 0;

    act(() => result.current[1]((s) => ({ ...s, shellColor: 'rosa' })));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(seen).toEqual(['rosa']);
    window.removeEventListener(EYE_STYLE_CHANGED_EVENT, listener);
  });
});
