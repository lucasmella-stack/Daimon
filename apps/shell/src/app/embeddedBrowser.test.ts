import { describe, expect, it } from 'vitest';

import { boundsFromRect, normalizeUrl, samePaneBounds } from './embeddedBrowser';

describe('normalizeUrl', () => {
  it('asume https cuando falta el esquema y conserva el explícito', () => {
    expect(normalizeUrl('localhost:5173/bots')).toBe('http://localhost:5173/bots');
    expect(normalizeUrl('127.0.0.1')).toBe('http://127.0.0.1/');
    expect(normalizeUrl('localhost.example.com')).toBe('https://localhost.example.com/');
    expect(normalizeUrl('daimon.localhost')).toBe('https://daimon.localhost/');
    expect(normalizeUrl('  www.mitienda.com ')).toBe('https://www.mitienda.com/');
    expect(normalizeUrl('http://127.0.0.1:5173/')).toBe('http://127.0.0.1:5173/');
  });

  it('rechaza texto con espacios, vacío y esquemas que no son web', () => {
    expect(normalizeUrl('hola mundo')).toBeNull();
    expect(normalizeUrl('')).toBeNull();
    expect(normalizeUrl('file:///etc/passwd')).toBeNull();
    expect(normalizeUrl('javascript:alert(1)')).toBeNull();
  });
});

describe('boundsFromRect', () => {
  it('redondea a píxeles lógicos y nunca manda un rectángulo vacío', () => {
    expect(boundsFromRect({ left: 10.4, top: 20.6, width: 300.2, height: 0 })).toEqual({ x: 10, y: 21, width: 300, height: 1 });
  });

  it('detecta rectángulos iguales para no reenviar bounds en cada frame', () => {
    const a = { x: 1, y: 2, width: 3, height: 4 };
    expect(samePaneBounds(a, { ...a })).toBe(true);
    expect(samePaneBounds(a, { ...a, width: 5 })).toBe(false);
    expect(samePaneBounds(null, a)).toBe(false);
  });
});
