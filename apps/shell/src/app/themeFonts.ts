/**
 * Las fuentes que trae un skin, cargadas antes de que se elija.
 *
 * Medido el 27/9/2026 en WebKitGTK 2.52 (el motor de la app de escritorio):
 * cambiar a Auro con Open Sauce sin cargar bloqueaba el hilo principal
 * 610–870 ms — la interfaz quedaba congelada al elegirlo — y con la fuente ya
 * cargada, 78 ms (Oscuro, 28 ms). Chromium no lo muestra. Por eso se cargan
 * cuando se abre el selector de tema, en un momento ocioso, y no en el clic.
 */

import { logger } from './logger';

/** Las caras (`font` shorthand) de cada skin que trae su propia tipografía. */
export const SKIN_FONT_FACES: Readonly<Record<string, readonly string[]>> = {
  auro: [
    '400 16px "Open Sauce One"',
    '700 16px "Open Sauce One"',
    '700 16px "Open Sauce Sans"',
    '900 16px "Open Sauce Sans"',
  ],
};

type IdleScheduler = (callback: () => void) => void;

type IdleWindow = Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number };

function whenIdle(callback: () => void): void {
  const win = window as IdleWindow;
  // Llamado sobre `window`: suelto, WebKit tira "Illegal invocation".
  if (typeof win.requestIdleCallback === 'function') win.requestIdleCallback(callback, { timeout: 1500 });
  else window.setTimeout(callback, 200);
}

/**
 * Carga, sin bloquear la interacción en curso, las fuentes de todos los skins.
 * Sin `document.fonts` (tests, navegadores viejos) no hace nada: la fuente se
 * cargará al aplicarse, como antes.
 *
 * @returns Una promesa que termina cuando están todas cargadas (o fallaron).
 */
export function prefetchSkinFonts(schedule: IdleScheduler = whenIdle): Promise<void> {
  const fonts = typeof document === 'undefined' ? undefined : document.fonts;
  if (!fonts) return Promise.resolve();
  const faces = Object.values(SKIN_FONT_FACES).flat();
  return new Promise((resolve) => {
    schedule(() => {
      void Promise.allSettled(faces.map((face) => fonts.load(face))).then((results) => {
        const failed = results.filter((r) => r.status === 'rejected').length;
        // Una fuente que no carga no rompe nada (cae a la del sistema), pero se dice.
        if (failed) logger.warn(`${failed} de ${faces.length} fuentes de skin no cargaron`);
        resolve();
      });
    });
  });
}
