import { logger } from './logger';

/**
 * Vigía de la página. El 25/10 la app "se congeló" y un minuto después ya
 * respondía, sin rastro de qué pasó. Hay dos formas de que la ventana no
 * conteste y se ven distinto: el bucle de eventos trabado (nada corre) y una
 * capa invisible encima de todo que se come los clics (el modal fantasma del
 * 27/9: todo anda, pero no se puede tocar nada). Las dos quedan en el registro
 * de la app, que abierta desde el menú es el journal.
 */

/** Un atraso así del bucle de eventos, con la ventana a la vista, se nota. */
export const STALL_MS = 2_000;
const TICK_MS = 1_000;
/** Debajo de esto una capa ya no se ve. */
const INVISIBLE_OPACITY = 0.05;
/** Una capa que tapa esta fracción de la ventana tapa la ventana. */
const COVERS_WINDOW = 0.9;

/** Cuánto se atrasó un tick, o null si llegó a tiempo o la ventana no estuvo a la vista. */
export function stallOf(elapsedMs: number, visibleThroughout: boolean): number | null {
  // WebKitGTK frena los temporizadores de una ventana tapada: ese hueco no es un tirón.
  if (!visibleThroughout) return null;
  const late = elapsedMs - TICK_MS;
  return late >= STALL_MS ? late : null;
}

type View = Pick<Window, 'innerWidth' | 'innerHeight' | 'getComputedStyle'>;

/** La capa casi transparente que tapa casi toda la ventana bajo `target`, si la hay. */
export function invisibleCover(target: Element | null, view: View): Element | null {
  const chain: Element[] = [];
  for (let el = target; el; el = el.parentElement) chain.push(el);
  // La opacidad que se ve es el producto de la propia y la de todos los ancestros.
  let ancestors = 1;
  const seen = new Map<Element, number>();
  for (const el of [...chain].reverse()) {
    ancestors *= Number(view.getComputedStyle(el).opacity || '1');
    seen.set(el, ancestors);
  }
  const area = view.innerWidth * view.innerHeight;
  for (const el of chain) {
    if ((seen.get(el) ?? 1) >= INVISIBLE_OPACITY) continue;
    const rect = el.getBoundingClientRect();
    if (area > 0 && (rect.width * rect.height) / area >= COVERS_WINDOW) return el;
  }
  return null;
}

function describe(el: Element): string {
  const classes = Array.from(el.classList).slice(0, 3);
  return [el.tagName.toLowerCase(), ...classes].join('.');
}

interface WatchOptions {
  win?: Window;
  now?: () => number;
  /** Qué ventana avisa (la principal, la pantallita o una sesión): cada una tiene su vigía. */
  where?: string;
}

/** Arranca el vigía; devuelve cómo pararlo. */
export function watchStalls({ win = window, now = () => performance.now(), where = 'main' }: WatchOptions = {}): () => void {
  const doc = win.document;
  const tag = `[daimon:${where}]`;
  const isVisible = () => doc.visibilityState === 'visible';
  let last = now();
  let visible = isVisible();
  const onVisibility = () => {
    if (!isVisible()) {
      visible = false;
      return;
    }
    // Vuelve a verse: el hueco hasta acá no cuenta, lo que venga después sí.
    last = now();
    visible = true;
  };
  const tick = win.setInterval(() => {
    const current = now();
    const stall = stallOf(current - last, visible && isVisible());
    if (stall !== null) {
      logger.warn(`${tag} la página estuvo trabada al menos ${(stall / 1000).toFixed(1)} s (el bucle de eventos no corrió)`);
    }
    last = current;
    visible = isVisible();
  }, TICK_MS);

  // Una vez por capa: en el modal fantasma se hace clic y clic, y el registro
  // es justo donde hay que encontrar la causa.
  const reported = new WeakSet<Element>();
  const onPointerDown = (event: Event) => {
    const cover = invisibleCover(event.target instanceof Element ? event.target : null, win);
    if (!cover || reported.has(cover)) return;
    reported.add(cover);
    logger.warn(`${tag} un clic cayó en una capa invisible que tapa la ventana: ${describe(cover)}`);
  };
  win.addEventListener('pointerdown', onPointerDown, true);
  doc.addEventListener('visibilitychange', onVisibility);
  return () => {
    win.clearInterval(tick);
    win.removeEventListener('pointerdown', onPointerDown, true);
    doc.removeEventListener('visibilitychange', onVisibility);
  };
}
