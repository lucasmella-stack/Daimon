import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadFromStorage, saveToStorage } from './storage';

function stubStorage(entries: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(entries));
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  });
  return store;
}

describe('storage helpers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('round-trips JSON values through save and load', () => {
    stubStorage();
    saveToStorage('k', { items: [1, 2], name: 'daimon' });
    expect(loadFromStorage<{ items: number[]; name: string }>('k', { items: [], name: '' }))
      .toEqual({ items: [1, 2], name: 'daimon' });
  });

  it('returns the fallback for missing keys and corrupt JSON', () => {
    stubStorage({ corrupt: '{not json' });
    expect(loadFromStorage('missing', 'default')).toBe('default');
    expect(loadFromStorage<string[]>('corrupt', [])).toEqual([]);
  });

  it('swallows storage failures on save (quota / unavailable)', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => undefined,
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => saveToStorage('k', 'v')).not.toThrow();
    // Best-effort no es silencioso (CONTRIBUTING §1): queda en el registro.
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('k'), expect.any(Error));
  });
});
