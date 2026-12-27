import { describe, expect, it } from 'vitest';
import { startHistory, step, visit } from './viewHistory';

describe('atrás y adelante entre vistas', () => {
  it('una vista nueva corta lo que había adelante', () => {
    let h = startHistory('chat');
    h = visit(h, 'editor');
    h = visit(h, 'kernel');
    h = step(h, -1);
    h = step(h, -1);
    expect(h.entries[h.index]).toBe('chat');
    h = visit(h, 'settings');
    expect(h.entries).toEqual(['chat', 'settings']);
    expect(step(h, 1)).toBe(h);
  });

  it('volver a la misma vista no suma, y no se pasa de los bordes', () => {
    const h = visit(startHistory('chat'), 'chat');
    expect(h.entries).toEqual(['chat']);
    expect(step(h, -1)).toBe(h);
  });
});
