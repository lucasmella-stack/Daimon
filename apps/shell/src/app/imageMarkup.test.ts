import { describe, expect, it, vi } from 'vitest';

import { arrowHead, composeMarkedImage, pixelBlock, pixelPatch, rectBox, stepInk, stepLabel, textBaseline, toImagePoint, type Mark } from './imageMarkup';

describe('toImagePoint', () => {
  const box = { left: 100, top: 50, width: 400, height: 200 };
  const natural = { width: 1600, height: 800 };

  it('pasa un punto de la pantalla a píxeles de la imagen original', () => {
    expect(toImagePoint(300, 150, box, natural)).toEqual([800, 400]);
  });

  it('un punto fuera de la imagen queda en su borde', () => {
    expect(toImagePoint(50, 400, box, natural)).toEqual([0, 800]);
  });
});

describe('rectBox', () => {
  it('arrastrar hacia arriba y a la izquierda da la misma caja', () => {
    expect(rectBox([30, 40], [10, 5])).toEqual({ x: 10, y: 5, w: 20, h: 35 });
  });
});

/** Un canvas de mentira que anota lo que se le dibuja. */
function fakeCanvas() {
  const calls: string[] = [];
  const ctx = {
    drawImage: vi.fn(() => calls.push('image')),
    beginPath: vi.fn(),
    moveTo: vi.fn((x: number, y: number) => calls.push(`moveTo ${x},${y}`)),
    lineTo: vi.fn((x: number, y: number) => calls.push(`lineTo ${x},${y}`)),
    stroke: vi.fn(() => calls.push('stroke')),
    strokeRect: vi.fn((x: number, y: number, w: number, h: number) => calls.push(`rect ${x},${y},${w},${h}`)),
    fillText: vi.fn((text: string, x: number, y: number) => calls.push(`text ${text} ${x},${y}`)),
    ellipse: vi.fn((x: number, y: number, rx: number, ry: number) => calls.push(`ellipse ${x},${y},${rx},${ry}`)),
    arc: vi.fn((x: number, y: number, r: number) => calls.push(`arc ${x},${y},${r}`)),
    fill: vi.fn(function (this: Record<string, unknown>) {
      calls.push(`fill ${String(this.fillStyle)}`);
    }),
    fillRect: vi.fn(function (this: Record<string, unknown>, x: number, y: number, w: number, h: number) {
      calls.push(`fillRect ${x},${y},${w},${h} ${String(this.fillStyle)}`);
    }),
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn((x: number, y: number) => calls.push(`scale ${x},${y}`)),
  } as Record<string, unknown>;
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ctx,
    toDataURL: (type: string) => `data:${type};base64,MARCADA`,
  };
  return { canvas: canvas as unknown as HTMLCanvasElement, ctx, calls };
}

const picture = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;

describe('composeMarkedImage', () => {
  it('dibuja la foto a su tamaño original y las marcas encima, en orden', async () => {
    const { canvas, ctx, calls } = fakeCanvas();
    const marks: Mark[] = [
      { kind: 'pen', points: [[1, 2], [3, 4]], color: '#ff3b30', width: 6 },
      { kind: 'rect', from: [50, 60], to: [10, 20], color: '#ffd60a', width: 4 },
      { kind: 'text', at: [5, 6], text: 'acá', color: '#ffffff', size: 24 },
    ];
    const out = await composeMarkedImage('data:image/png;base64,FOTO', marks, () => canvas, async () => picture);

    expect(out).toEqual({ base64: 'MARCADA', mime: 'image/jpeg' });
    expect(canvas.width).toBe(640);
    expect(canvas.height).toBe(480);
    expect(calls).toEqual(['image', 'moveTo 1,2', 'lineTo 3,4', 'stroke', 'rect 10,20,40,40', `text acá 5,${textBaseline([5, 6], 24)}`]);
    expect(ctx.font).toBe('600 24px sans-serif');
  });

  it('una foto enorme se achica a 2048 px del lado largo, con las marcas en su lugar', async () => {
    const { canvas, calls } = fakeCanvas();
    const big = { naturalWidth: 8000, naturalHeight: 6000 } as HTMLImageElement;
    await composeMarkedImage('x', [{ kind: 'rect', from: [0, 0], to: [800, 600], color: '#000', width: 8 }], () => canvas, async () => big);
    expect([canvas.width, canvas.height]).toEqual([2048, 1536]);
    expect(calls).toEqual(['scale 0.256,0.256', 'image', 'rect 0,0,800,600']);
  });

  it('el texto va en la misma línea base numérica que en la pantalla (WebKitGTK corría «hanging» 2 px)', async () => {
    const { canvas, ctx, calls } = fakeCanvas();
    await composeMarkedImage('x', [{ kind: 'text', at: [1, 10], text: 'a', color: '#000', size: 20 }], () => canvas, async () => picture);
    expect(ctx.textBaseline).toBe('alphabetic');
    expect(calls).toContain(`text a 1,${textBaseline([1, 10], 20)}`);
    expect(textBaseline([1, 10], 20)).toBe(26);
  });

  it('un trazo de un solo punto (un clic) igual deja un punto visible', async () => {
    const { canvas, calls } = fakeCanvas();
    await composeMarkedImage('x', [{ kind: 'pen', points: [[7, 8]], color: '#000', width: 6 }], () => canvas, async () => picture);
    expect(calls).toEqual(['image', 'moveTo 7,8', 'lineTo 7,8', 'stroke']);
  });

  it('línea, flecha y elipse se dibujan con su forma', async () => {
    const { canvas, calls } = fakeCanvas();
    const marks: Mark[] = [
      { kind: 'line', from: [0, 0], to: [10, 0], color: '#000', width: 2 },
      { kind: 'arrow', from: [0, 0], to: [100, 0], color: '#000', width: 4 },
      { kind: 'ellipse', from: [10, 20], to: [50, 40], color: '#000', width: 2 },
    ];
    await composeMarkedImage('x', marks, () => canvas, async () => picture);
    const [left, right] = arrowHead([0, 0], [100, 0], 4);
    expect(calls).toEqual([
      'image',
      'moveTo 0,0', 'lineTo 10,0', 'stroke',
      'moveTo 0,0', 'lineTo 100,0', `moveTo ${left[0]},${left[1]}`, 'lineTo 100,0', `lineTo ${right[0]},${right[1]}`, 'stroke',
      'ellipse 30,30,20,10', 'stroke',
    ]);
  });

  it('el paso es un círculo lleno del color con su número centrado, en tinta que se lea', async () => {
    const { canvas, ctx, calls } = fakeCanvas();
    await composeMarkedImage('x', [{ kind: 'step', at: [40, 50], n: 3, color: '#ff3b30', radius: 20 }], () => canvas, async () => picture);
    const label = stepLabel([40, 50], 20);
    expect(calls).toEqual(['image', 'arc 40,50,20', 'fill #ff3b30', `text 3 ${label.x},${label.y}`]);
    expect(ctx.textAlign).toBe('center');
  });

  it('ocultar pega encima la zona pixelada de la foto, en su lugar', async () => {
    const { factory, made } = fakeCanvases();
    await composeMarkedImage('x', [{ kind: 'redact', from: [30, 40], to: [10, 20], block: 8 }], factory, async () => picture);
    const [surface, , patch] = made;
    expect(surface!.calls).toEqual(['drawImage foto 0,0', 'drawImage canvas2 10,20,20,20']);
    expect(patch!.width).toBe(20);
  });

  it('si no se puede pixelar, ocultar tapa de negro: nunca deja ver lo de abajo', async () => {
    const { canvas, calls } = fakeCanvas();
    let first = true;
    const factory = () => {
      if (first) {
        first = false;
        return canvas;
      }
      return { getContext: () => null } as unknown as HTMLCanvasElement;
    };
    await composeMarkedImage('x', [{ kind: 'redact', from: [30, 40], to: [10, 20], block: 8 }], factory, async () => picture);
    expect(calls).toEqual(['image', 'fillRect 10,20,20,20 #000000']);
  });

  it('sin canvas 2d no inventa una imagen', async () => {
    const canvas = { getContext: () => null } as unknown as HTMLCanvasElement;
    await expect(composeMarkedImage('x', [], () => canvas, async () => picture)).resolves.toBeNull();
  });
});

describe('arrowHead', () => {
  it('las dos alas salen hacia atrás desde la punta, a 30° y 4 veces el grosor', () => {
    const [left, right] = arrowHead([0, 0], [100, 0], 5);
    expect(left[0]).toBeCloseTo(100 - 20 * Math.cos(Math.PI / 6));
    expect(left[1]).toBeCloseTo(-20 * Math.sin(Math.PI / 6));
    expect(right[0]).toBeCloseTo(left[0]);
    expect(right[1]).toBeCloseTo(-left[1]);
  });
});

describe('stepInk', () => {
  it('número blanco sobre colores oscuros y negro sobre los claros', () => {
    expect(stepInk('#ff3b30')).toBe('#ffffff');
    expect(stepInk('#0a84ff')).toBe('#ffffff');
    expect(stepInk('#e8ff2e')).toBe('#000000');
    expect(stepInk('#ffffff')).toBe('#000000');
    expect(stepInk('#bbbbbb')).toBe('#000000');
    expect(stepInk('#30d158')).toBe('#000000');
  });
});

/** Varios canvas de mentira: cada uno anota lo que se le dibuja y con qué suavizado. */
function fakeCanvases() {
  const made: { width: number; height: number; calls: string[]; smoothing: boolean[] }[] = [];
  const factory = () => {
    const id = made.length;
    const record = { width: 0, height: 0, calls: [] as string[], smoothing: [] as boolean[] };
    const ctx = {
      imageSmoothingEnabled: true,
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      drawImage: vi.fn(function (this: { imageSmoothingEnabled: boolean }, source: unknown, ...args: number[]) {
        const name = source === picture ? 'foto' : `canvas${made.findIndex((other) => other === (source as { record?: unknown }).record)}`;
        record.smoothing.push(this.imageSmoothingEnabled);
        record.calls.push(args.length ? `drawImage ${name} ${args.join(',')}` : `drawImage ${name}`);
      }),
    };
    const canvas = {
      record,
      get width() { return record.width; },
      set width(value: number) { record.width = value; },
      get height() { return record.height; },
      set height(value: number) { record.height = value; },
      getContext: () => ctx,
      toDataURL: () => `data:image/png;base64,C${id}`,
    };
    made.push(record);
    return canvas as unknown as HTMLCanvasElement;
  };
  return { factory, made };
}

describe('pixelBlock', () => {
  it('cuadros grandes: un cincuentavo del lado largo, nunca menos de 12 px', () => {
    expect(pixelBlock({ width: 1200, height: 700 })).toBe(24);
    expect(pixelBlock({ width: 700, height: 1859 })).toBe(37);
    expect(pixelBlock({ width: 300, height: 200 })).toBe(12);
  });
});

describe('pixelPatch', () => {
  it('achica la zona a un píxel por cuadro y la vuelve a agrandar sin suavizar', () => {
    const { factory, made } = fakeCanvases();
    const patch = pixelPatch(picture, { x: 10, y: 20, w: 100, h: 50 }, 24, factory);
    const [small, big] = made;
    expect([small!.width, small!.height]).toEqual([5, 3]);
    expect(small!.calls).toEqual(['drawImage foto 10,20,100,50,0,0,5,3']);
    expect([big!.width, big!.height]).toEqual([100, 50]);
    expect(big!.calls).toEqual(['drawImage canvas0 0,0,100,50']);
    expect(big!.smoothing).toEqual([false]);
    expect(patch).not.toBeNull();
  });

  it('una zona sin ancho no arma nada', () => {
    const { factory } = fakeCanvases();
    expect(pixelPatch(picture, { x: 10, y: 20, w: 0, h: 50 }, 24, factory)).toBeNull();
  });
});
