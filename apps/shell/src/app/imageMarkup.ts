/**
 * Marcar una foto antes de mandarla, como en Claude: lápiz, las formas de
 * Claude (línea, flecha, rectángulo, elipse, paso y ocultar, 29/10) y texto encima de la imagen. Las marcas viven en píxeles de la imagen original, así el
 * dibujo en pantalla (SVG sobre la foto) y la imagen que se manda (canvas) coinciden.
 */
import type { PhotoAttachment } from './photoAttachment';

export type Point = [number, number];
export type ShapeTool = 'line' | 'arrow' | 'rect' | 'ellipse' | 'step' | 'redact';
export type MarkTool = 'pen' | 'text' | ShapeTool;

/** Lo que se arrastra de una esquina a la otra. Un miembro por forma: así el tipo se angosta con `kind`. */
type Dragged<K extends string> = { kind: K; from: Point; to: Point; color: string; width: number };

export type Mark =
  | { kind: 'pen'; points: Point[]; color: string; width: number }
  | Dragged<'line'>
  | Dragged<'arrow'>
  | Dragged<'rect'>
  | Dragged<'ellipse'>
  | { kind: 'redact'; from: Point; to: Point; block: number }
  | { kind: 'step'; at: Point; n: number; color: string; radius: number }
  | { kind: 'text'; at: Point; text: string; color: string; size: number };

/** El menú de formas, en el orden de Claude. */
export const SHAPES: { id: ShapeTool; label: string }[] = [
  { id: 'line', label: 'Línea' },
  { id: 'arrow', label: 'Flecha' },
  { id: 'rect', label: 'Rectángulo' },
  { id: 'ellipse', label: 'Elipse' },
  { id: 'step', label: 'Paso' },
  { id: 'redact', label: 'Ocultar' },
];

/** Si no se puede pixelar, Ocultar tapa de negro opaco: nunca deja ver lo de abajo. */
export const REDACT_FILL = '#000000';

/** Rojo primero: es lo que se usa para señalar. El amarillo es el de la estela. */
export const MARK_COLORS = [
  { id: 'rojo', label: 'Rojo', value: '#ff3b30' },
  { id: 'amarillo', label: 'Amarillo', value: '#e8ff2e' },
  { id: 'azul', label: 'Azul', value: '#0a84ff' },
  { id: 'verde', label: 'Verde', value: '#30d158' },
  { id: 'blanco', label: 'Blanco', value: '#ffffff' },
  { id: 'negro', label: 'Negro', value: '#000000' },
] as const;

/** Grosor del trazo en píxeles de pantalla; el texto se escribe 4 veces más alto. */
export const MARK_WIDTHS = [
  { id: 'fino', label: 'Fino', value: 2 },
  { id: 'medio', label: 'Medio', value: 4 },
  { id: 'grueso', label: 'Grueso', value: 8 },
] as const;

export const TEXT_SCALE = 4;

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Un punto de la pantalla, en píxeles de la imagen original (pegado al borde si cae afuera). */
export function toImagePoint(
  clientX: number,
  clientY: number,
  box: Box,
  natural: { width: number; height: number },
): Point {
  const clamp = (value: number, max: number) => Math.min(max, Math.max(0, value));
  return [
    clamp(((clientX - box.left) * natural.width) / box.width, natural.width),
    clamp(((clientY - box.top) * natural.height) / box.height, natural.height),
  ];
}

/** La caja de un rectángulo arrastrado en cualquier dirección. */
export function rectBox(from: Point, to: Point) {
  return {
    x: Math.min(from[0], to[0]),
    y: Math.min(from[1], to[1]),
    w: Math.abs(to[0] - from[0]),
    h: Math.abs(to[1] - from[1]),
  };
}

/** Las dos alas de la flecha: salen hacia atrás desde la punta, a 30° y 4 veces el grosor. */
export function arrowHead(from: Point, to: Point, width: number): [Point, Point] {
  const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const length = width * 4;
  const wing = (turn: number): Point => [
    to[0] - length * Math.cos(angle + turn),
    to[1] - length * Math.sin(angle + turn),
  ];
  return [wing(Math.PI / 6), wing(-Math.PI / 6)];
}

/** El número va blanco sobre colores oscuros y negro sobre los claros (amarillo, blanco). */
export function stepInk(color: string): string {
  const channel = (at: number) => parseInt(color.slice(at, at + 2), 16) / 255;
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return luminance > 0.5 ? '#000000' : '#ffffff';
}

/** El número del paso, centrado en el círculo con la misma línea base alfabética que el texto. */
export function stepLabel(at: Point, radius: number) {
  const size = Math.round(radius * 1.1);
  return { x: at[0], y: at[1] + size * 0.36, size };
}

/**
 * Dónde va la línea base del texto: el clic marca la esquina de arriba y la letra se apoya
 * 0,8 de su alto más abajo. La pantalla (SVG) y la imagen final (canvas) usan ESTE número con
 * la línea base alfabética: con `hanging` en los dos, WebKitGTK los corría 2 px (28/10).
 */
export const textBaseline = (at: Point, size: number) => at[1] + size * 0.8;

/** La misma tipografía en el SVG de la pantalla y en el canvas de la imagen final. */
export const markFont = (size: number) => `600 ${size}px sans-serif`;

/**
 * El lado de cada cuadro de Ocultar, en píxeles de la foto: un cincuentavo del lado largo y
 * nunca menos de 12. Cuadros chicos dejan adivinar el texto de abajo (29/10).
 */
export const pixelBlock = (natural: { width: number; height: number }) =>
  Math.max(12, Math.round(Math.max(natural.width, natural.height) / 50));

/**
 * La zona de la foto pixelada, del tamaño de la zona: se achica a un píxel por cuadro y se
 * vuelve a agrandar sin suavizar. Es dibujo de canvas y no un filtro, así anda igual en la
 * pantalla (WebKitGTK no aplica filtros en SVG) y en la imagen que se manda.
 */
export function pixelPatch(
  source: CanvasImageSource,
  box: { x: number; y: number; w: number; h: number },
  block: number,
  canvas: () => HTMLCanvasElement,
): HTMLCanvasElement | null {
  const width = Math.round(box.w);
  const height = Math.round(box.h);
  if (width < 1 || height < 1) return null;
  const small = canvas();
  small.width = Math.max(1, Math.ceil(width / block));
  small.height = Math.max(1, Math.ceil(height / block));
  const shrink = small.getContext('2d');
  const big = canvas();
  big.width = width;
  big.height = height;
  const grow = big.getContext('2d');
  if (!shrink || !grow) return null;
  shrink.drawImage(source, box.x, box.y, box.w, box.h, 0, 0, small.width, small.height);
  grow.imageSmoothingEnabled = false;
  grow.drawImage(small, 0, 0, width, height);
  return big;
}

type Ctx = CanvasRenderingContext2D;

/** Arma el parche de Ocultar; `null` si este equipo no puede (y entonces se tapa de negro). */
type Pixelate = (box: { x: number; y: number; w: number; h: number }, block: number) => CanvasImageSource | null;

export function drawMarks(ctx: Ctx, marks: Mark[], pixelate: Pixelate = () => null): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.textBaseline = 'alphabetic';
  for (const mark of marks) {
    if (mark.kind === 'text') {
      ctx.textAlign = 'start';
      ctx.fillStyle = mark.color;
      ctx.font = markFont(mark.size);
      ctx.fillText(mark.text, mark.at[0], textBaseline(mark.at, mark.size));
      continue;
    }
    if (mark.kind === 'redact') {
      const box = rectBox(mark.from, mark.to);
      const patch = pixelate(box, mark.block);
      if (patch) {
        ctx.drawImage(patch, box.x, box.y, box.w, box.h);
        continue;
      }
      ctx.fillStyle = REDACT_FILL;
      ctx.fillRect(box.x, box.y, box.w, box.h);
      continue;
    }
    if (mark.kind === 'step') {
      ctx.beginPath();
      ctx.arc(mark.at[0], mark.at[1], mark.radius, 0, Math.PI * 2);
      ctx.fillStyle = mark.color;
      ctx.fill();
      const label = stepLabel(mark.at, mark.radius);
      ctx.fillStyle = stepInk(mark.color);
      ctx.font = markFont(label.size);
      ctx.textAlign = 'center';
      ctx.fillText(String(mark.n), label.x, label.y);
      continue;
    }
    ctx.strokeStyle = mark.color;
    ctx.lineWidth = mark.width;
    if (mark.kind === 'rect') {
      const box = rectBox(mark.from, mark.to);
      ctx.strokeRect(box.x, box.y, box.w, box.h);
      continue;
    }
    if (mark.kind === 'ellipse') {
      const box = rectBox(mark.from, mark.to);
      ctx.beginPath();
      ctx.ellipse(box.x + box.w / 2, box.y + box.h / 2, box.w / 2, box.h / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
      continue;
    }
    if (mark.kind === 'line' || mark.kind === 'arrow') {
      ctx.beginPath();
      ctx.moveTo(...mark.from);
      ctx.lineTo(...mark.to);
      if (mark.kind === 'arrow') {
        const [left, right] = arrowHead(mark.from, mark.to, mark.width);
        ctx.moveTo(...left);
        ctx.lineTo(...mark.to);
        ctx.lineTo(...right);
      }
      ctx.stroke();
      continue;
    }
    const [first, ...rest] = mark.points;
    if (!first) continue;
    ctx.beginPath();
    ctx.moveTo(...first);
    // Un clic sin arrastrar es un punto: sin un segundo punto el canvas no dibuja nada.
    for (const point of rest.length > 0 ? rest : [first]) ctx.lineTo(...point);
    ctx.stroke();
  }
  ctx.restore();
}

async function loadImage(source: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = source;
  await image.decode();
  return image;
}

export const MAX_SIDE = 2048;

/** La foto con las marcas encima, a su tamaño original (hasta `MAX_SIDE`), como JPEG en base64 (sin `data:`). */
export async function composeMarkedImage(
  source: string,
  marks: Mark[],
  canvas: () => HTMLCanvasElement = () => document.createElement('canvas'),
  load: (source: string) => Promise<HTMLImageElement> = loadImage,
): Promise<PhotoAttachment | null> {
  const picture = await load(source);
  const surface = canvas();
  const ctx = surface.getContext('2d');
  if (!ctx) return null;
  // Una foto de teléfono (48 MP) no entra en un canvas en todos los motores y pesa megas
  // de más para el modelo: se achica al lado largo máximo; las marcas, con ella.
  const scale = Math.min(1, MAX_SIDE / Math.max(picture.naturalWidth, picture.naturalHeight));
  surface.width = Math.round(picture.naturalWidth * scale);
  surface.height = Math.round(picture.naturalHeight * scale);
  if (scale < 1) ctx.scale(scale, scale);
  ctx.drawImage(picture, 0, 0);
  drawMarks(ctx, marks, (box, block) => pixelPatch(picture, box, block, canvas));
  const base64 = surface.toDataURL('image/jpeg', 0.9).split(',')[1];
  return base64 ? { base64, mime: 'image/jpeg' } : null;
}
