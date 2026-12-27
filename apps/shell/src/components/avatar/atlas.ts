import { MONITOR_ATLAS } from "./monitorFrames";

export type AtlasSource = HTMLImageElement | ImageBitmap;

/** Cada hoja decodificada una sola vez para toda la app (una por color de carcasa). */
const atlases = new Map<string, Promise<AtlasSource>>();
export function loadAtlas(src: string = MONITOR_ATLAS.src): Promise<AtlasSource> {
  let promise = atlases.get(src);
  if (!promise) {
    promise = new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    }).then((img): Promise<AtlasSource> | AtlasSource =>
      typeof createImageBitmap === "function" ? createImageBitmap(img) : img,
    );
    atlases.set(src, promise);
    // Si falla se olvida la promesa para reintentar la próxima vez; el error lo
    // registra el que la espera (ver el efecto de MonitorAvatar).
    promise.catch(() => {
      atlases.delete(src);
    });
  }
  return promise;
}

/**
 * La carcasa se dibuja en un canvas: los dos cuadros vecinos del atlas con un fundido
 * exacto (abajo con alfa 1−t, arriba sumado con alfa t). Antes era el atlas entero
 * corrido con `transform` dentro de una ventana: WebKitGTK pinta esas capas grandes por
 * baldosas y al saltar de cuadro asomaba una sin pintar (el monitor "pestañeaba").
 */
export function drawFrames(
  ctx: CanvasRenderingContext2D,
  atlas: AtlasSource,
  lower: number,
  upper: number,
  t: number,
) {
  const { cols, rows } = MONITOR_ATLAS;
  const cw = atlas.width / cols;
  const ch = atlas.height / rows;
  const { width, height } = ctx.canvas;
  const cell = (i: number, alpha: number) => {
    ctx.globalAlpha = alpha;
    ctx.drawImage(atlas, (i % cols) * cw, Math.floor(i / cols) * ch, cw, ch, 0, 0, width, height);
  };
  ctx.globalCompositeOperation = "source-over";
  ctx.clearRect(0, 0, width, height);
  cell(lower, t > 0.001 ? 1 - t : 1);
  if (t > 0.001) {
    ctx.globalCompositeOperation = "lighter";
    cell(upper, t);
    ctx.globalCompositeOperation = "source-over";
  }
  ctx.globalAlpha = 1;
}
