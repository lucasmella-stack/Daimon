// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FREE_GROUP } from '@daimon/core';

import { readRecentModels, rememberModels } from '../../app/recentModels';
import { ModelMenuPanel, type ModelMenuEntry } from './ModelMenuPanel';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const entry = (id: string, extra: Partial<ModelMenuEntry> = {}): ModelMenuEntry => ({
  id,
  label: `Modelo ${id}`,
  icon: null,
  group: 'Proveedor',
  checked: false,
  onSelect: vi.fn(),
  ...extra,
});

function show(cloud: ModelMenuEntry[]) {
  return render(<ModelMenuPanel initialRoute="cloud" local={[]} cloud={cloud} emptyCloud="" onClose={() => {}} />);
}
const order = () => screen.getAllByRole('menuitemradio').map((row) => /Modelo ([a-e])/.exec(row.textContent ?? '')?.[1]).join('');

// Lucas, 23/12: con varios para elegir, los que se vienen usando tienen que estar al principio.
describe('ModelMenuPanel: recientes', () => {
  it('el que está en uso y los últimos elegidos van arriba de todo, con su título y sin repetirse', () => {
    rememberModels(['b', 'd']);
    show([entry('a'), entry('b'), entry('c', { checked: true }), entry('d'), entry('e')]);
    expect(order()).toBe('cdbae');
    expect(screen.getByText('Recientes')).toBeTruthy();
  });

  it('elegir uno lo anota primero, y segundo el que se deja', () => {
    const elegido = entry('e');
    show([entry('a'), entry('b'), entry('c', { checked: true }), entry('d'), elegido]);
    fireEvent.click(screen.getByText('Modelo e'));
    expect(elegido.onSelect).toHaveBeenCalledTimes(1);
    expect(readRecentModels()).toEqual(['e', 'c']);
  });

  it('un gratis en recientes sigue avisando que pueden entrenar con tus datos', () => {
    rememberModels(['b']);
    show([entry('a'), entry('b', { group: FREE_GROUP }), entry('c'), entry('d')]);
    expect(order()).toBe('bacd');
    expect(screen.getByText(FREE_GROUP)).toBeTruthy();
  });

  it('con tres o menos no separa nada', () => {
    rememberModels(['c']);
    show([entry('a'), entry('b'), entry('c')]);
    expect(order()).toBe('abc');
    expect(screen.queryByText('Recientes')).toBeNull();
  });
});
