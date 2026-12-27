// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { SETTINGS_STORAGE_KEY } from '../../app/identity';
import { EYE_STYLE_PALETTES } from '../avatar/eyes';
import { CrtMonitor } from './CrtMonitor';

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-theme');
  localStorage.clear();
});

const glowOf = (container: HTMLElement) =>
  (container.querySelector('[data-eye-style]') as HTMLElement | null)?.style.getPropertyValue(
    '--color-crt-eye-glow',
  );

describe('CrtMonitor con sprite', () => {
  it('la mascota lleva el color del personaje también en Auro', async () => {
    const { container } = render(<CrtMonitor state="idle" size={96} />);
    expect(glowOf(container)).toBe(EYE_STYLE_PALETTES.daimon.glow);

    document.documentElement.setAttribute('data-theme', 'auro');
    await act(async () => {
      await Promise.resolve();
    });
    expect(glowOf(container)).toBe(EYE_STYLE_PALETTES.daimon.glow);
  });

  it('es el personaje elegido en Ajustes', () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ eyeStyle: 'marvin' }));
    const { container } = render(<CrtMonitor state="idle" size={96} />);
    expect(container.querySelector('[data-eye-style]')?.getAttribute('data-eye-style')).toBe('marvin');
    expect(glowOf(container)).toBe(EYE_STYLE_PALETTES.marvin.glow);
  });
});
