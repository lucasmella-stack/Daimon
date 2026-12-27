// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readRecentModels, rememberModels } from './recentModels';

beforeEach(() => localStorage.clear());

describe('recentModels', () => {
  it('el último usado queda primero, sin repetirse, y hay un tope', () => {
    rememberModels(['a', 'b']);
    rememberModels(['a']);
    expect(readRecentModels()).toEqual(['a', 'b']);
    rememberModels(Array.from({ length: 20 }, (_, i) => `m${i}`));
    expect(readRecentModels()).toHaveLength(12);
    expect(readRecentModels()[0]).toBe('m19');
  });

  it('algo roto guardado, o sin almacenamiento, es como no tener recientes', () => {
    localStorage.setItem('daimon.recentModels', '{roto');
    expect(readRecentModels()).toEqual([]);
    localStorage.setItem('daimon.recentModels', '{"a":1}');
    expect(readRecentModels()).toEqual([]);
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('sin almacenamiento');
    });
    expect(readRecentModels()).toEqual([]);
    get.mockRestore();
  });
});
