// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import { ARGOS_COLORS, ARGOS_KEY, closeTab, enterArgos, leaveArgos, neighborOf, placeTab, pruneTabs, readArgos } from './argos';

beforeEach(() => localStorage.clear());
const ids = () => readArgos().tabs.map((tab) => tab.id);

describe('modo Argos', () => {
  it('arranca apagado; entrar con una sesión lo prende con su pestaña', () => {
    expect(readArgos()).toEqual({ on: false, tabs: [] });
    enterArgos('a');
    expect(readArgos().on).toBe(true);
    expect(ids()).toEqual(['a']);
  });

  it('salir conserva las pestañas para la próxima', () => {
    enterArgos('a');
    placeTab('b');
    leaveArgos();
    expect(readArgos().on).toBe(false);
    expect(ids()).toEqual(['a', 'b']);
  });

  it('cada sesión tiene su color y no cambia al cerrar ni al reordenar otras', () => {
    enterArgos('a');
    placeTab('b');
    placeTab('c');
    const colorOf = (id: string) => readArgos().tabs.find((tab) => tab.id === id)?.color;
    const before = colorOf('c');
    expect(new Set(readArgos().tabs.map((tab) => tab.color)).size).toBe(3);
    closeTab('a');
    placeTab('c', 0);
    expect(colorOf('c')).toBe(before);
    // El color que quedó libre lo toma la siguiente.
    placeTab('d');
    expect(new Set(readArgos().tabs.map((tab) => tab.color)).size).toBe(3);
  });

  it('con más sesiones que colores se repiten parejo', () => {
    for (let i = 0; i < ARGOS_COLORS.length * 2; i++) placeTab(`s${i}`);
    const uses = ARGOS_COLORS.map((_, color) => readArgos().tabs.filter((tab) => tab.color === color).length);
    expect(uses).toEqual(ARGOS_COLORS.map(() => 2));
  });

  it('soltar pone la sesión en ese lugar, y una que ya estaba se mueve sin duplicarse', () => {
    ['a', 'b', 'c'].forEach((id) => placeTab(id));
    placeTab('x', 1);
    expect(ids()).toEqual(['a', 'x', 'b', 'c']);
    placeTab('a', 3);
    expect(ids()).toEqual(['x', 'b', 'a', 'c']);
    placeTab('c', 0);
    expect(ids()).toEqual(['c', 'x', 'b', 'a']);
  });

  it('agregar sin lugar una que ya está no la mueve', () => {
    ['a', 'b'].forEach((id) => placeTab(id));
    placeTab('a');
    expect(ids()).toEqual(['a', 'b']);
  });

  it('al cerrar la del frente sigue la de la izquierda, o la de la derecha si era la primera', () => {
    expect(neighborOf(['a', 'b', 'c'], 'b')).toBe('a');
    expect(neighborOf(['a', 'b', 'c'], 'a')).toBe('b');
    expect(neighborOf(['a'], 'a')).toBeNull();
  });

  it('las borradas se van; con la lista vacía (todavía cargando) no se toca nada', () => {
    ['a', 'b'].forEach((id) => placeTab(id));
    pruneTabs([]);
    expect(ids()).toEqual(['a', 'b']);
    pruneTabs(['b']);
    expect(ids()).toEqual(['b']);
  });

  it('lo guardado roto o a medias no rompe', () => {
    localStorage.setItem(ARGOS_KEY, '{mal');
    expect(readArgos()).toEqual({ on: false, tabs: [] });
    localStorage.setItem(ARGOS_KEY, JSON.stringify({ on: true, tabs: [{ id: 'a', color: 99 }, { id: 3 }, null, { id: 'a', color: 0 }] }));
    expect(readArgos()).toEqual({ on: true, tabs: [{ id: 'a', color: 0 }] });
  });
});
