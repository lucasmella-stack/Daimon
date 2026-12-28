// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { EFFORT_STORAGE_KEY, readVariant, readVariantFor } from '../../app/effort';
import type { ChatModelOption } from '../../app/models';
import { clearVariantCache } from '../../hooks/useModelVariants';
import { EffortSelect } from './EffortSelect';

afterEach(() => {
  cleanup();
  localStorage.clear();
  clearVariantCache();
  vi.restoreAllMocks();
});

const model = (id: string): ChatModelOption => ({
  id, label: id, provider: 'cloud', brand: 'deepseek', locked: false, description: '',
});

/** El host contesta las variantes de cada modelo (GET /v1/reasoning/variants). */
function hostSays(variants: Record<string, string[]>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const id = new URL(String(input)).searchParams.get('model') ?? '';
    return new Response(JSON.stringify({ variants: variants[id] ?? [] }), { status: 200 });
  });
}

describe('EffortSelect', () => {
  it('un modelo que no razona no muestra selector', async () => {
    hostSays({ 'gpt-4o': [] });
    const { container } = render(<EffortSelect model={model('gpt-4o')} />);
    await new Promise((r) => setTimeout(r, 0));
    expect(container.innerHTML).toBe('');
  });

  it('muestra Default y las variantes que el host dice que tiene el modelo', async () => {
    hostSays({ 'deepseek-v4-pro': ['low', 'high', 'max'] });
    render(<EffortSelect model={model('deepseek-v4-pro')} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Esfuerzo: Default' }));
    const slider = screen.getByRole('slider', { name: 'Esfuerzo' });
    expect(slider.getAttribute('aria-valuemax')).toBe('3');
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(slider.getAttribute('aria-valuetext')).toBe('Bajo');
    expect(readVariant('deepseek-v4-pro')).toBe('low');
    fireEvent.keyDown(slider, { key: 'End' });
    expect(readVariant('deepseek-v4-pro')).toBe('max');
  });

  it('la pista se llena en el color de los ojos hasta la variante elegida', async () => {
    hostSays({ 'deepseek-v4-pro': ['low', 'high', 'max'] });
    localStorage.setItem(EFFORT_STORAGE_KEY, JSON.stringify({ 'deepseek-v4-pro': 'high' }));
    render(<EffortSelect model={model('deepseek-v4-pro')} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Esfuerzo: Alto' }));
    const fill = screen.getByTestId('effort-fill');
    expect(fill.className).toContain('bg-accent');
    // Default, Bajo, Alto, Máximo: Alto es la parada 2 de 3.
    expect(parseFloat(fill.style.width)).toBeCloseTo(66.67, 1);
  });

  it('volver a Default borra la elección: no se manda nada', async () => {
    hostSays({ 'deepseek-v4-pro': ['low', 'high', 'max'] });
    localStorage.setItem(EFFORT_STORAGE_KEY, JSON.stringify({ 'deepseek-v4-pro': 'high' }));
    render(<EffortSelect model={model('deepseek-v4-pro')} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Esfuerzo: Alto' }));
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'Home' });
    expect(readVariant('deepseek-v4-pro')).toBeNull();
  });

  it('sin host no hay selector, y un guardado raro no rompe nada', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('sin host'));
    localStorage.setItem(EFFORT_STORAGE_KEY, 'null');
    const { container } = render(<EffortSelect model={model('deepseek-v4-pro')} />);
    await new Promise((r) => setTimeout(r, 0));
    expect(container.innerHTML).toBe('');
    expect(readVariant('deepseek-v4-pro')).toBeNull();
    expect(readVariantFor('deepseek-v4-pro', ['low'])).toBe('default');
  });
});
