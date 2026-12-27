import { describe, expect, it } from 'vitest';

import { DEFAULT_SUMMARY_ORDER, moveSection, normalizeOrder } from './summaryOrder';

describe('el orden del Resumen', () => {
  it('sin nada guardado es el de siempre', () => {
    expect(normalizeOrder(null)).toEqual(DEFAULT_SUMMARY_ORDER);
    expect(normalizeOrder('{roto')).toEqual(DEFAULT_SUMMARY_ORDER);
  });

  it('lo guardado se respeta, sin repetidos ni desconocidos, y no se pierde ningún bloque', () => {
    expect(normalizeOrder(['cambios', 'entorno', 'x', 'cambios'])).toEqual([
      'cambios',
      'entorno',
      'contexto',
      'conectores',
      'resultados',
      'tareas',
    ]);
  });

  it('mover un bloque hacia arriba lo deja antes del destino', () => {
    expect(moveSection(DEFAULT_SUMMARY_ORDER, 'tareas', 'entorno')[0]).toBe('tareas');
  });

  it('mover un bloque hacia abajo lo deja después del destino', () => {
    const moved = moveSection(DEFAULT_SUMMARY_ORDER, 'entorno', 'cambios');
    expect(moved.indexOf('entorno')).toBe(moved.indexOf('cambios') + 1);
  });
});
