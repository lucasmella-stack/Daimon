// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';

import { SETTINGS_STORAGE_KEY } from '../../app/identity';
import { EYE_STYLE_PALETTES } from '../avatar/eyes';
import { CrtEyes } from './CrtEyes';

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: query.includes('reduce'),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

describe('CrtEyes', () => {
  it('los ojos llevan el color del personaje como variables, no como hue-rotate (que WebKitGTK ignora dentro del SVG)', () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ eyeStyle: 'marvin' }));
    const { container } = render(<CrtEyes state="idle" size={40} />);
    const root = container.firstElementChild as HTMLElement;

    expect(root.style.getPropertyValue('--color-crt-eye-glow')).toBe(EYE_STYLE_PALETTES.marvin.glow);
    expect(container.innerHTML).not.toContain('hue-rotate');
  });

  it('en Auro también: el color es del personaje, no del tema', () => {
    document.documentElement.setAttribute('data-theme', 'auro');
    const { container } = render(<CrtEyes state="idle" size={40} />);
    const root = container.firstElementChild as HTMLElement;

    expect(root.style.getPropertyValue('--color-crt-eye-glow')).toBe(EYE_STYLE_PALETTES.daimon.glow);
  });

  it('dibuja los dos ojos del personaje como píldoras con halo', () => {
    const { container } = render(<CrtEyes state="idle" size={40} />);
    const cores = container.querySelectorAll('[data-eye-core]');

    expect(cores).toHaveLength(2);
    expect(cores[0]!.tagName.toLowerCase()).toBe('rect');
    expect(container.querySelectorAll('[filter]').length).toBeGreaterThan(0);
  });

  it('pensando muestra la barra de carga en lugar de los ojos', () => {
    const { container } = render(<CrtEyes state="thinking" size={40} />);
    expect(container.querySelectorAll('[data-eye-core]')).toHaveLength(0);
    expect(container.querySelector('.crt-load-bar')).toBeNull(); // con movimiento reducido, sin animar
  });

  it('la pantallita no tiene animaciones infinitas ni blend (WebKitGTK la redibujaba en cada cuadro)', () => {
    const { container } = render(<CrtEyes state="idle" size={40} />);
    const html = container.innerHTML;
    for (const cls of ['crt-flicker', 'crt-beam', 'crt-eye-breath']) expect(html).not.toContain(cls);
    expect(html).not.toContain('mix-blend-mode');
  });
});
