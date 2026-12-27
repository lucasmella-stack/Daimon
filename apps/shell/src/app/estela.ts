/**
 * La estela: lo que se dibuja con el mouse mientras Daimon mira va marcado sobre la captura
 * (spec «senalar-con-estela»).
 *
 * Los trazos llegan del ayudante que dibuja (`estela.rs`) en píxeles lógicos del escritorio;
 * las pantallas capturadas traen su lugar en ese mismo escritorio. Acá se arma UNA imagen con
 * las pantallas que tienen trazos, cada una donde está, y los trazos encima.
 */
import { POINTED_FRAME, type CapturedScreen } from './screenCapture';

export type Point = [number, number];
export interface Stroke {
  points: Point[];
}

/** El amarillo flúor que Lucas eligió en el prototipo (18/10/2026). El ayudante que dibuja la
 * estela lo recibe del Rust (`ESTELA_COLOR` en estela.rs); un test de ahí los mantiene iguales. */
export const ESTELA_COLOR = '#e8ff2e';

/** Una pantalla sin lugar (`width = 0`, fuera de Linux) es la única: contiene todo. */
const contains = (shot: CapturedScreen, [x, y]: Point) =>
  shot.width === 0 || (x >= shot.x && x < shot.x + shot.width && y >= shot.y && y < shot.y + shot.height);

/** Las pantallas donde hay algún punto de algún trazo, en el orden en que llegaron. */
export function screensWithStrokes(shots: CapturedScreen[], strokes: Stroke[]): CapturedScreen[] {
  return shots.filter((shot) => strokes.some((stroke) => stroke.points.some((point) => contains(shot, point))));
}

export interface Placement {
  scale: number;
  width: number;
  height: number;
  origin: Point;
}

/** La caja del escritorio que abarca esas pantallas, achicada (nunca agrandada) al ancho máximo. */
export function placeScreens(shots: CapturedScreen[], maxWidth: number): Placement {
  const left = Math.min(...shots.map((shot) => shot.x));
  const top = Math.min(...shots.map((shot) => shot.y));
  const right = Math.max(...shots.map((shot) => shot.x + shot.width));
  const bottom = Math.max(...shots.map((shot) => shot.y + shot.height));
  const scale = Math.min(1, maxWidth / (right - left));
  return { scale, width: Math.round((right - left) * scale), height: Math.round((bottom - top) * scale), origin: [left, top] };
}

/** Un punto del escritorio, en la imagen. */
export function project([x, y]: Point, placement: Placement): Point {
  return [(x - placement.origin[0]) * placement.scale, (y - placement.origin[1]) * placement.scale];
}

async function loadImage(source: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = source;
  await image.decode();
  return image;
}

/**
 * La imagen marcada, JPEG en base64 (sin el prefijo `data:`). `null` si no hay trazos o
 * ninguna pantalla los contiene.
 */
export async function composeMarkedFrame(
  shots: CapturedScreen[],
  strokes: Stroke[],
  canvas: () => HTMLCanvasElement = () => document.createElement('canvas'),
  load: (source: string) => Promise<HTMLImageElement> = loadImage,
): Promise<string | null> {
  const marked = screensWithStrokes(shots, strokes);
  if (marked.length === 0) return null;
  const placed = await Promise.all(
    marked.map(async (shot) => {
      const image = await load(`data:image/jpeg;base64,${shot.image}`);
      // Sin lugar, la pantalla mide lo que mide su imagen.
      return shot.width === 0 ? { ...shot, width: image.naturalWidth, height: image.naturalHeight, picture: image } : { ...shot, picture: image };
    }),
  );
  const placement = placeScreens(placed, POINTED_FRAME.maxWidth);
  const surface = canvas();
  surface.width = placement.width;
  surface.height = placement.height;
  const ctx = surface.getContext('2d');
  if (!ctx) return null;
  for (const shot of placed) {
    const [x, y] = project([shot.x, shot.y], placement);
    ctx.drawImage(shot.picture, x, y, shot.width * placement.scale, shot.height * placement.scale);
  }
  ctx.save();
  ctx.strokeStyle = ESTELA_COLOR;
  ctx.lineWidth = Math.max(3, 5 * placement.scale);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.shadowColor = ESTELA_COLOR;
  ctx.shadowBlur = 12 * placement.scale;
  for (const stroke of strokes) {
    const [first, ...rest] = stroke.points.map((point) => project(point, placement));
    if (!first) continue;
    ctx.beginPath();
    ctx.moveTo(...first);
    for (const point of rest) ctx.lineTo(...point);
    ctx.stroke();
  }
  ctx.restore();
  return surface.toDataURL('image/jpeg', POINTED_FRAME.quality).split(',')[1] ?? null;
}
