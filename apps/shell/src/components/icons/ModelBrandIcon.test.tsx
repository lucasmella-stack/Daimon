// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';

import type { ModelBrand } from '../../app/models';
import { SETTINGS_STORAGE_KEY } from '../../app/identity';
import { EYE_STYLE_PALETTES } from '../avatar/eyes';
import { SHELL_COLORS } from '../avatar/shells';
import { ModelBrandIcon } from './ModelBrandIcon';

afterEach(() => cleanup());

describe('ModelBrandIcon: el logo de verdad de cada marca', () => {
  it('DeepSeek muestra su logo del catálogo, no un dibujo', () => {
    const { container } = render(<ModelBrandIcon brand="deepseek" size={15} />);
    const logo = container.querySelector('[data-provider-logo="deepseek"]');
    expect(logo?.getAttribute('src')).toBe('/providers/deepseek.svg');
  });

  it('la marca de Anthropic es el logo de Claude, no el de Claude Code', () => {
    const { container } = render(<ModelBrandIcon brand="anthropic" size={15} />);
    expect(container.querySelector('[data-provider-logo]')?.getAttribute('src')).toBe('/providers/claude.svg');
  });

  it('todas las marcas de nube tienen logo; la propia de Daimon, su monitor', () => {
    const brands: ModelBrand[] = ['anthropic', 'openai', 'google', 'qwen', 'xiaomi', 'deepseek', 'zhipu', 'openrouter'];
    for (const brand of brands) {
      const { container } = render(<ModelBrandIcon brand={brand} />);
      expect(container.querySelector('[data-provider-logo]'), brand).toBeTruthy();
      cleanup();
    }
    const { container } = render(<ModelBrandIcon brand="daimon" />);
    expect(container.querySelector('[data-provider-logo]')).toBeNull();
    expect(container.querySelector('svg')).toBeTruthy();
  });

  it('Daimon es el monitor con los colores del logo de la app: carcasa y ojos de Ajustes', () => {
    const { container } = render(<ModelBrandIcon brand="daimon" size={15} />);
    const monitor = container.querySelector('svg[data-daimon-monitor]');
    expect(monitor).toBeTruthy();
    expect(monitor?.getAttribute('width')).toBe('15');
    // Como el logo por defecto: carcasa crema, vidrio negro y los ojos celestes de daimon.
    const carcasa = monitor?.querySelector('[data-carcasa]');
    expect(carcasa?.getAttribute('fill-rule')).toBe('evenodd');
    expect(carcasa?.getAttribute('fill')).toBe(SHELL_COLORS.crema.swatch);
    expect(monitor?.querySelector('[data-vidrio]')).toBeTruthy();
    const ojos = [...(monitor?.querySelectorAll('[data-ojo]') ?? [])];
    expect(ojos).toHaveLength(2);
    expect(ojos.every((ojo) => ojo.getAttribute('fill') === EYE_STYLE_PALETTES.daimon.glow)).toBe(true);
    expect(monitor?.querySelector('circle')).toBeNull();
  });

  it('si en Ajustes la carcasa es roja y los ojos los de Ada, el ícono también', () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ shellColor: 'rojo', eyeStyle: 'ada' }));
    const { container } = render(<ModelBrandIcon brand="daimon" />);
    expect(container.querySelector('[data-carcasa]')?.getAttribute('fill')).toBe(SHELL_COLORS.rojo.swatch);
    const ojos = [...container.querySelectorAll('[data-ojo]')];
    expect(ojos.every((ojo) => ojo.getAttribute('fill') === EYE_STYLE_PALETTES.ada.glow)).toBe(true);
    // Los de Ada van inclinados; los de daimon no.
    expect(ojos.every((ojo) => (ojo.getAttribute('transform') ?? '').startsWith('rotate(7'))).toBe(true);
    localStorage.removeItem(SETTINGS_STORAGE_KEY);
  });
});
