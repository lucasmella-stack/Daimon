/**
 * La pantalla vista DESDE la ventana de la pantallita.
 *
 * WebKit exige que `getDisplayMedia` salga de un gesto real del usuario
 * ("getDisplayMedia must be called from a user gesture handler"). Los botones
 * de compartir viven en la pantallita, pero la captura corría en la ventana
 * principal, que recibía la orden como un evento: para WebKit eso ya NO es un
 * gesto, y rechazaba siempre. Por eso capturamos acá, en la ventana del clic, y
 * mandamos el cuadro ya listo a la principal, que es la que habla con el chat.
 */

import { logger } from './logger';

/**
 * Un token visual del modelo cubre 32x32 px: Qwen3-VL usa parches de 16 con
 * merge 2x2 (llama.cpp, PROJECTOR_TYPE_QWEN3VL). Contar en tokens y no en
 * píxeles es lo que deja comparar el costo de un cuadro contra la ventana de
 * contexto y contra `--image-max-tokens` del server.
 */
export function visualTokensFor(width: number, height: number): number {
  return Math.round((width / 32) * (height / 32));
}

export interface FrameProfile {
  /** Ancho máximo del cuadro; más ancho = más tokens visuales = más detalle. */
  maxWidth: number;
  /** Calidad JPEG (0-1). */
  quality: number;
}

/**
 * Lo señalado va entero y nítido: es para que lea código, un traceback, un menú.
 * La pantalla a resolución nativa (1920x1080 = 2.025 tokens, justo bajo el
 * `--image-max-tokens 2048` del server, así que llama-server no la reescala) y
 * con poca compresión: JPEG agresivo mete ringing en los bordes de las letras,
 * que es exactamente lo que el modelo tiene que leer.
 */
export const POINTED_FRAME: FrameProfile = { maxWidth: 1920, quality: 0.92 };

let screenStream: MediaStream | null = null;
/**
 * El video que mira el stream, vivo mientras la pantalla está abierta. Antes
 * cada captura armaba uno nuevo y esperaba a que arrancara: si la pantalla no
 * cambiaba, el stream no mandaba un cuadro nuevo y esa espera no terminaba
 * nunca. Con uno solo, siempre tiene a mano el último cuadro.
 */
let screenVideo: HTMLVideoElement | null = null;

const FIRST_FRAME_TIMEOUT_MS = 4000;
const FRAME_TIMEOUT_MS = 1500;
/** `HTMLMediaElement.HAVE_CURRENT_DATA`: hay un cuadro para dibujar. */
const HAVE_CURRENT_DATA = 2;

/** Espera a que el video tenga un cuadro. `false` = se cumplió el plazo sin ninguno. */
export async function waitForFrame(video: { readyState: number }, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (video.readyState < HAVE_CURRENT_DATA) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return true;
}

/** El cuadro que el video tiene ahora, en JPEG base64 (sin el prefijo data:). */
function drawFrame(video: HTMLVideoElement, track: MediaStreamTrack | undefined, profile: FrameProfile): string | null {
  // El cuadro viaja como texto base64 por el puente nativo, así que el ancho se
  // acota al del perfil. Nunca se agranda (ratio <= 1): estirar píxeles no
  // agrega información, sólo tokens.
  const sourceWidth = video.videoWidth || track?.getSettings().width || 1280;
  const sourceHeight = video.videoHeight || track?.getSettings().height || 720;
  const ratio = Math.min(1, profile.maxWidth / sourceWidth);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(sourceWidth * ratio);
  canvas.height = Math.round(sourceHeight * ratio);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', profile.quality).split(',')[1] ?? null;
}

/** Manda una imagen como "lo señalado": acompaña el próximo mensaje de la persona. */
export async function sendPointedFrame(image: string, pointer?: [number, number]): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  // El punto (el centro de lo marcado, en el escritorio) viaja pegado detrás de un `|`: el
  // Rust lo pasa tal cual y la app lo separa (`parsePointedPointer`).
  await invoke('send_screen_frame', { image: pointer ? `${image}|${pointer[0]},${pointer[1]}` : image });
}

/**
 * ¿La pantalla se le pide al sistema desde el Rust (`capture.rs`) y no a esta
 * ventana? En Linux sí: `getDisplayMedia` no entrega nada en GNOME sobre
 * Wayland con la app en X11 (el diálogo del sistema queda fuera de la vista).
 * Se pregunta una vez; fuera de Tauri no hay a quién preguntarle y es que no.
 */
let nativeCapture: boolean | null = null;

async function usesNativeCapture(): Promise<boolean> {
  if (nativeCapture === null) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      nativeCapture = (await invoke<boolean>('screen_capture_native')) === true;
    } catch (cause) {
      // Fuera de Tauri no hay a quién preguntarle, y es que no. No se graba: un
      // tropiezo al arrancar no puede dejar a Linux en `getDisplayMedia`, que ahí no anda.
      logger.warn('No se pudo saber si la captura es nativa:', cause);
      return false;
    }
  }
  return nativeCapture;
}

/** Un comando de captura del Rust. Su error llega como texto: se vuelve un Error con ese motivo. */
async function nativeCommand<T>(name: string): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  try {
    return await invoke<T>(name);
  } catch (cause) {
    throw cause instanceof Error ? cause : new Error(String(cause));
  }
}

/** Sólo para tests: olvida si la captura es nativa y cualquier stream abierto. */
export function __resetScreenCaptureForTests(): void {
  nativeCapture = null;
  stopScreenStream();
}

export function stopScreenStream(): void {
  screenStream?.getTracks().forEach((t) => t.stop());
  screenStream = null;
  if (screenVideo) {
    screenVideo.pause();
    screenVideo.srcObject = null;
    screenVideo = null;
  }
}

/**
 * Deja la pantalla lista para señalar cosas. El sistema pregunta qué compartir
 * una sola vez. Donde la captura es nativa (Linux) el permiso queda recordado
 * entre sesiones; donde no, el stream queda abierto mientras Daimon acompaña y
 * esto tiene que llamarse DESDE el gesto (el clic).
 *
 * El stream abierto no manda nada por su cuenta: Daimon sólo ve el cuadro que
 * se le señala (`grabScreens`, la estela). El puntero va dibujado en el cuadro.
 */
export async function openScreenStream(): Promise<void> {
  if (await usesNativeCapture()) {
    // Con el permiso ya dado no hay nada que abrir: cada captura es un pedido suelto
    // al sistema. La PRIMERA vez el sistema muestra su diálogo, y se le pide acá
    // —antes de prender la estela— tirando esa captura: si el diálogo saliera
    // al capturar, ir a aceptarlo movería el puntero de lo que se quería mostrar.
    if (!(await nativeCommand<boolean>('screen_capture_ready'))) await nativeCommand<CapturedScreen[]>('capture_screens');
    return;
  }
  if (screenStream) return;
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface: 'monitor', cursor: 'always' } as MediaTrackConstraints,
  });
  screenStream = stream;
  // Si se corta desde la barra del sistema, el track termina solo: la próxima
  // vez que se señale hay que volver a pedir la pantalla.
  stream.getVideoTracks()[0]?.addEventListener('ended', stopScreenStream);
  const video = document.createElement('video');
  video.srcObject = stream;
  video.muted = true;
  screenVideo = video;
  // No se espera a `play()`: si el stream no manda nada, esa promesa no termina.
  void video.play().catch((cause: unknown) => logger.warn('El video de la pantalla no arrancó:', cause));
  if (!(await waitForFrame(video, FIRST_FRAME_TIMEOUT_MS))) {
    stopScreenStream();
    throw new Error('La pantalla no mandó ninguna imagen.');
  }
}

/**
 * Una pantalla capturada: dónde está en el escritorio (píxeles lógicos; `width = 0` si no se
 * sabe) y su imagen, JPEG en base64 con el puntero dibujado.
 */
export interface CapturedScreen {
  x: number;
  y: number;
  width: number;
  height: number;
  image: string;
}

/**
 * Las pantallas compartidas en este momento, enteras y con el puntero. En Linux las pide el
 * Rust al sistema (todas las que se compartieron); fuera de Linux es el cuadro de la pantalla
 * abierta en esta ventana, sin lugar. Vacío = no había pantalla abierta.
 */
export async function grabScreens(): Promise<CapturedScreen[]> {
  if (await usesNativeCapture()) return nativeCommand<CapturedScreen[]>('capture_screens');
  if (!screenStream || !screenVideo) return [];
  if (!(await waitForFrame(screenVideo, FRAME_TIMEOUT_MS))) return [];
  // A resolución de captura suelta: lo señalado suele ser letra chica.
  const image = drawFrame(screenVideo, screenStream.getVideoTracks()[0], POINTED_FRAME);
  return image ? [{ x: 0, y: 0, width: 0, height: 0, image }] : [];
}

