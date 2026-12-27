// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { MONOKAI_THEME_IDS } from '../app/themes';
import type { DaimonSettings } from '../app/settingsTypes';
import { surfaceTheme, useEditorTheme } from './useEditorTheme';

function settings(overrides: Partial<DaimonSettings>): DaimonSettings {
  return { editorTheme: 'auto', nightStartHour: 20, nightEndHour: 7, ...overrides } as DaimonSettings;
}

describe('useEditorTheme', () => {
  it('un tema explícito se respeta tal cual, incluido cada filtro de Monokai Pro', () => {
    expect(renderHook(() => useEditorTheme(settings({ editorTheme: 'light' }))).result.current).toBe('light');
    expect(renderHook(() => useEditorTheme(settings({ editorTheme: 'dark' }))).result.current).toBe('dark');
    for (const id of MONOKAI_THEME_IDS) {
      expect(renderHook(() => useEditorTheme(settings({ editorTheme: id }))).result.current).toBe(id);
    }
  });

  it('automático sólo alterna entre claro y oscuro según la franja nocturna', () => {
    const hour = new Date().getHours();
    const night = renderHook(() => useEditorTheme(settings({ editorTheme: 'auto', nightStartHour: hour, nightEndHour: (hour + 1) % 24 }))).result.current;
    const day = renderHook(() => useEditorTheme(settings({ editorTheme: 'auto', nightStartHour: (hour + 2) % 24, nightEndHour: (hour + 3) % 24 }))).result.current;
    expect(night).toBe('dark');
    expect(day).toBe('light');
  });
});

describe('surfaceTheme', () => {
  it('claro, Auro y Monokai Pro Light son superficies claras; el resto, oscuras', () => {
    expect(surfaceTheme('light')).toBe('light');
    expect(surfaceTheme('auro')).toBe('light');
    expect(surfaceTheme('monokai-light')).toBe('light');
    expect(surfaceTheme('dark')).toBe('dark');
    for (const id of MONOKAI_THEME_IDS.filter((t) => t !== 'monokai-light')) {
      expect(surfaceTheme(id)).toBe('dark');
    }
  });
});
