// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_UI_FONT,
  MONOKAI_THEME_IDS,
  THEME_OPTIONS,
  UI_FONT_OPTIONS,
  applyRootTheme,
  isEditorThemeSetting,
  isLightTheme,
  isUiFont,
  toggledSurfaceTheme,
} from './themes';

describe('THEME_OPTIONS', () => {
  it('lista claro, oscuro, Auro (claro y oscuro) y los siete filtros de Monokai Pro con sus etiquetas', () => {
    expect(THEME_OPTIONS.map((o) => o.id)).toEqual([
      'light',
      'dark',
      'auro',
      'auro-dark',
      'monokai',
      'monokai-classic',
      'monokai-machine',
      'monokai-octagon',
      'monokai-ristretto',
      'monokai-spectrum',
      'monokai-light',
    ]);
    const monokai = THEME_OPTIONS.filter((o) => o.group === 'Monokai Pro');
    expect(monokai.map((o) => o.label)).toEqual([
      'Monokai Pro',
      'Monokai Pro · Classic',
      'Monokai Pro · Machine',
      'Monokai Pro · Octagon',
      'Monokai Pro · Ristretto',
      'Monokai Pro · Spectrum',
      'Monokai Pro · Light',
    ]);
    expect(MONOKAI_THEME_IDS).toEqual(monokai.map((o) => o.id));
  });

  it('valida los ids de tema guardados (incluido auto y el monokai viejo)', () => {
    expect(isEditorThemeSetting('auto')).toBe(true);
    expect(isEditorThemeSetting('monokai')).toBe(true);
    expect(isEditorThemeSetting('monokai-light')).toBe(true);
    expect(isEditorThemeSetting('auro')).toBe(true);
    expect(isEditorThemeSetting('solarized')).toBe(false);
    expect(isEditorThemeSetting(undefined)).toBe(false);
  });
});

describe('Auro', () => {
  it('va justo debajo de Oscuro, con su nombre', () => {
    const ids = THEME_OPTIONS.map((o) => o.id);
    expect(ids.indexOf('auro')).toBe(ids.indexOf('dark') + 1);
    expect(THEME_OPTIONS.find((o) => o.id === 'auro')?.label).toBe('Auro');
  });
});

describe('UI_FONT_OPTIONS', () => {
  it('ofrece la de Daimon (default), JetBrains Mono, dos sans empaquetadas y las del sistema', () => {
    expect(UI_FONT_OPTIONS.map((o) => o.id)).toEqual(['daimon', 'jetbrains', 'manrope', 'space-grotesk', 'system-mono', 'system']);
    expect(UI_FONT_OPTIONS.map((o) => o.label)).toEqual([
      'Daimon (sans, títulos mono)',
      'JetBrains Mono',
      'Manrope',
      'Space Grotesk',
      'Monospace del sistema',
      'Sans del sistema',
    ]);
    expect(DEFAULT_UI_FONT).toBe('daimon');
    expect(isUiFont('manrope')).toBe(true);
    expect(isUiFont('comic-sans')).toBe(false);
    expect(isUiFont(undefined)).toBe(false);
  });
});

describe('applyRootTheme', () => {
  it('cuelga data-theme y data-font del root', () => {
    const root = document.createElement('html');
    applyRootTheme(root, 'monokai-octagon', 'manrope');
    expect(root.getAttribute('data-theme')).toBe('monokai-octagon');
    expect(root.getAttribute('data-font')).toBe('manrope');
    applyRootTheme(root, 'light', 'jetbrains');
    expect(root.getAttribute('data-theme')).toBe('light');
    expect(root.getAttribute('data-font')).toBe('jetbrains');
  });
});

describe('toggledSurfaceTheme', () => {
  it('desde un tema claro va a Oscuro y desde uno oscuro a Claro (Monokai Light es claro)', () => {
    expect(toggledSurfaceTheme('light')).toBe('dark');
    expect(toggledSurfaceTheme('monokai-light')).toBe('dark');
    expect(toggledSurfaceTheme('dark')).toBe('light');
    expect(toggledSurfaceTheme('monokai')).toBe('light');
    expect(toggledSurfaceTheme('auto')).toBe('light');
  });

  it('Auro alterna con Auro oscuro sin perder el skin', () => {
    expect(toggledSurfaceTheme('auro')).toBe('auro-dark');
    expect(toggledSurfaceTheme('auro-dark')).toBe('auro');
    expect(isLightTheme('auro-dark')).toBe(false);
  });
});
