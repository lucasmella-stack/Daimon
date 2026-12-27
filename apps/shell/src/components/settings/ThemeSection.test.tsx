// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { MONOKAI_THEME_IDS, THEME_OPTIONS, UI_FONT_OPTIONS } from '../../app/themes';
import type { DaimonSettings } from '../../app/settingsTypes';
import { ThemeSection } from './ThemeSection';

const prefetch = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../app/themeFonts', () => ({ prefetchSkinFonts: prefetch }));

afterEach(() => {
  cleanup();
  prefetch.mockClear();
});

const base = { editorTheme: 'dark', uiFont: 'jetbrains', nightStartHour: 20, nightEndHour: 7 } as DaimonSettings;

describe('ThemeSection', () => {
  it('con el selector abierto precarga las fuentes de los skins (elegir Auro no congela la app)', () => {
    render(<ThemeSection settings={base} onUpdateSettings={vi.fn()} />);
    expect(prefetch).toHaveBeenCalledTimes(1);
  });

  it('ofrece auto, claro, oscuro, Auro y los filtros de Monokai Pro en orden', () => {
    render(<ThemeSection settings={base} onUpdateSettings={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Tema/ }));
    // El <optgroup> nativo se aplana: auto + los temas sin grupo + Monokai Pro.
    const labels = screen.getAllByRole('option').map((o) => o.textContent);
    expect(labels).toEqual(['Automático (oscuro de noche)', ...THEME_OPTIONS.map((o) => o.label)]);
    const monokaiLabels = labels.slice(1 + THEME_OPTIONS.filter((o) => !o.group).length);
    expect(monokaiLabels).toEqual(
      MONOKAI_THEME_IDS.map((id) => THEME_OPTIONS.find((o) => o.id === id)!.label),
    );
    expect(monokaiLabels).toContain('Monokai Pro · Ristretto');
  });

  it('cambiar el filtro lo guarda como tema explícito (y el monokai viejo sigue valiendo)', () => {
    const onUpdateSettings = vi.fn();
    render(<ThemeSection settings={base} onUpdateSettings={onUpdateSettings} />);
    fireEvent.click(screen.getByRole('button', { name: /^Tema/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Monokai Pro · Spectrum' }));
    expect(onUpdateSettings).toHaveBeenCalledWith(expect.objectContaining({ editorTheme: 'monokai-spectrum' }));
    fireEvent.click(screen.getByRole('button', { name: /^Tema/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Monokai Pro' }));
    expect(onUpdateSettings).toHaveBeenCalledWith(expect.objectContaining({ editorTheme: 'monokai' }));
    render(<ThemeSection settings={{ ...base, editorTheme: 'monokai' }} onUpdateSettings={vi.fn()} />);
    expect((screen.getAllByRole('button', { name: /^Tema/ }).at(-1) as HTMLElement).textContent?.trim()).toBe('Monokai Pro');
  });

  it('ofrece un selector de fuente con los nombres visibles y guarda uiFont', () => {
    const onUpdateSettings = vi.fn();
    render(<ThemeSection settings={base} onUpdateSettings={onUpdateSettings} />);
    const trigger = screen.getByRole('button', { name: /^Fuente/ });
    expect(trigger.textContent).toContain('JetBrains Mono');
    fireEvent.click(trigger);
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(UI_FONT_OPTIONS.map((o) => o.label));
    fireEvent.click(screen.getByRole('option', { name: 'Space Grotesk' }));
    expect(onUpdateSettings).toHaveBeenCalledWith(expect.objectContaining({ uiFont: 'space-grotesk', editorTheme: 'dark' }));
  });

  it('las horas de noche siguen apareciendo sólo en automático', () => {
    render(<ThemeSection settings={{ ...base, editorTheme: 'auto' }} onUpdateSettings={vi.fn()} />);
    expect(screen.getByText(/noche desde/)).toBeTruthy();
    cleanup();
    render(<ThemeSection settings={{ ...base, editorTheme: 'monokai-light' }} onUpdateSettings={vi.fn()} />);
    expect(screen.queryByText(/noche desde/)).toBeNull();
  });

  it('con Auro la fuente la trae el skin: el selector se ve deshabilitado y lo dice', () => {
    render(<ThemeSection settings={{ ...base, editorTheme: 'auro' }} onUpdateSettings={vi.fn()} />);
    expect((screen.getByRole('button', { name: /^Fuente/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Qué es «Fuente»' }));
    expect(screen.getByText('Auro trae la suya (Open Sauce).')).toBeTruthy();
  });
});
