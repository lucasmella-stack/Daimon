import { describe, expect, it, vi } from 'vitest';

import { composeMarkedFrame, placeScreens, project, screensWithStrokes, type Stroke } from './estela';
import type { CapturedScreen } from './screenCapture';

// Las pantallas de Lucas (18/10/2026): la de la laptop abajo a la izquierda, la Acer a la derecha.
const LAPTOP: CapturedScreen = { x: 0, y: 359, width: 1920, height: 1080, image: 'LAPTOP' };
const ACER: CapturedScreen = { x: 1920, y: 0, width: 1920, height: 1080, image: 'ACER' };
const stroke = (...points: Array<[number, number]>): Stroke => ({ points });

describe('qué pantallas van', () => {
  it('sólo la que tiene trazos', () => {
    expect(screensWithStrokes([LAPTOP, ACER], [stroke([100, 500], [120, 520])])).toEqual([LAPTOP]);
  });

  it('un trazo que cruza de una pantalla a la otra lleva las dos', () => {
    expect(screensWithStrokes([LAPTOP, ACER], [stroke([1800, 600], [2000, 600])])).toEqual([LAPTOP, ACER]);
  });

  it('sin trazos, ninguna', () => {
    expect(screensWithStrokes([LAPTOP, ACER], [])).toEqual([]);
  });

  it('una pantalla sin lugar (fuera de Linux) es la única y contiene todo', () => {
    const unknown = { x: 0, y: 0, width: 0, height: 0, image: 'X' };
    expect(screensWithStrokes([unknown], [stroke([5000, 5000], [5001, 5001])])).toEqual([unknown]);
  });
});

describe('dónde va cada pantalla en la imagen', () => {
  it('una sola, a su tamaño', () => {
    expect(placeScreens([LAPTOP], 1920)).toEqual({ scale: 1, width: 1920, height: 1080, origin: [0, 359] });
  });

  it('las dos, como están en el escritorio y achicadas al ancho máximo', () => {
    expect(placeScreens([LAPTOP, ACER], 1920)).toEqual({ scale: 0.5, width: 1920, height: 720, origin: [0, 0] });
  });

  it('un punto del escritorio cae en su lugar de la imagen', () => {
    expect(project([2020, 50], placeScreens([LAPTOP, ACER], 1920))).toEqual([1010, 25]);
  });
});

describe('la imagen con los trazos', () => {
  function fakeCanvas() {
    const ctx = {
      drawImage: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
    };
    const canvas = { width: 0, height: 0, getContext: () => ctx, toDataURL: vi.fn(() => 'data:image/jpeg;base64,MARCADA') };
    return { canvas: canvas as unknown as HTMLCanvasElement, ctx };
  }
  const load = vi.fn(async () => ({ naturalWidth: 1920, naturalHeight: 1080 }) as unknown as HTMLImageElement);

  it('sin trazos no hay nada que mandar', async () => {
    const { canvas } = fakeCanvas();
    expect(await composeMarkedFrame([LAPTOP], [], () => canvas, load)).toBeNull();
  });

  it('dibuja cada pantalla en su lugar y cada trazo encima', async () => {
    const { canvas, ctx } = fakeCanvas();
    const strokes = [stroke([1800, 600], [2000, 600]), stroke([2100, 100], [2200, 150], [2300, 100])];

    const image = await composeMarkedFrame([LAPTOP, ACER], strokes, () => canvas, load);

    expect(image).toBe('MARCADA');
    expect(ctx.drawImage).toHaveBeenCalledTimes(2);
    expect(ctx.drawImage).toHaveBeenNthCalledWith(2, expect.anything(), 960, 0, 960, 540);
    expect(ctx.stroke.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(canvas.width).toBe(1920);
    expect(canvas.height).toBe(720);
  });

  it('una pantalla sin lugar toma el tamaño de su imagen', async () => {
    const { canvas, ctx } = fakeCanvas();
    const unknown = { x: 0, y: 0, width: 0, height: 0, image: 'X' };

    expect(await composeMarkedFrame([unknown], [stroke([10, 10], [20, 20])], () => canvas, load)).toBe('MARCADA');
    expect(ctx.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1920, 1080);
  });
});
