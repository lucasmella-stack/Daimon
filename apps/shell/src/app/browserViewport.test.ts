import { describe, expect, it } from 'vitest';

import { localServerPort, VIEWPORTS, viewportFrame } from './browserViewport';

const pane = { x: 100, y: 50, width: 640, height: 600 };

describe('viewportFrame', () => {
  it('sin viewport, la página llena el panel', () => {
    expect(viewportFrame(pane, 'panel')).toEqual({ bounds: pane, zoom: 1 });
  });

  it('un móvil entra entero, centrado y con sus proporciones', () => {
    const { bounds, zoom } = viewportFrame(pane, 'phone');
    expect(zoom).toBeCloseTo(600 / 812);
    expect(bounds).toEqual({ x: 100 + Math.round((640 - 277) / 2), y: 50, width: 277, height: 600 });
  });

  it('un escritorio se achica hasta el ancho del panel', () => {
    const { bounds, zoom } = viewportFrame(pane, 'desktop');
    expect(zoom).toBe(0.5);
    expect(bounds).toEqual({ x: 100, y: 150, width: 640, height: 400 });
  });

  it('nunca agranda, ni pide un zoom que el lado nativo rechaza', () => {
    expect(viewportFrame({ x: 0, y: 0, width: 2000, height: 2000 }, 'phone').zoom).toBe(1);
    expect(viewportFrame({ x: 0, y: 0, width: 1, height: 1 }, 'desktop').zoom).toBe(0.1);
  });
});

it('los tamaños se nombran con palabras neutras', () => {
  expect(VIEWPORTS.map((one) => one.label)).toEqual(['El del panel', 'Móvil', 'Tablet', 'Escritorio']);
});

describe('localServerPort', () => {
  it('sólo los servidores de esta compu', () => {
    expect(localServerPort('http://localhost:5173/a')).toBe(5173);
    expect(localServerPort('http://127.0.0.1/')).toBe(80);
    expect(localServerPort('https://daimon.localhost/')).toBe(443);
    expect(localServerPort('https://localhost.example.com:5173/')).toBeNull();
    expect(localServerPort('file:///home/yo/a.html')).toBeNull();
    expect(localServerPort(null)).toBeNull();
  });
});
