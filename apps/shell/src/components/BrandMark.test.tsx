// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { SETTINGS_STORAGE_KEY } from '../app/identity';
import { BrandMark } from './BrandMark';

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

describe('BrandMark', () => {
  it('sin elegir, es el monitor de daimon', () => {
    render(<BrandMark alt="Daimon" className="h-9" />);
    expect(screen.getByRole('img', { name: 'Daimon' }).getAttribute('src')).toBe('/retro/logo-daimon-256.webp');
  });

  it('es el del personaje elegido, también en Auro, fijo y con la misma caja', () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ eyeStyle: 'ada' }));
    document.documentElement.setAttribute('data-theme', 'auro');
    const { container } = render(<BrandMark alt="Daimon" className="h-9" />);
    const mark = screen.getByRole('img', { name: 'Daimon' });
    expect(mark.getAttribute('src')).toBe('/retro/logo-ada-256.webp');
    expect(mark.parentElement?.className).toContain('h-9');
    // Fija: sin el SVG animado de los ojos, que WebKitGTK repintaba sin parar.
    expect(container.querySelector('svg')).toBeNull();
  });

  it('lleva la carcasa elegida', () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ eyeStyle: 'marvin', shellColor: 'verde-auro' }));
    render(<BrandMark alt="Daimon" />);
    expect(screen.getByRole('img', { name: 'Daimon' }).getAttribute('src')).toBe(
      '/retro/logo-marvin-verde-auro-256.webp',
    );
  });

  it('marca su imagen para que la sombra no dependa del nombre del archivo', () => {
    render(<BrandMark alt="Daimon" />);
    expect(screen.getByRole('img', { name: 'Daimon' }).parentElement?.hasAttribute('data-brand-mark')).toBe(true);
  });
});
