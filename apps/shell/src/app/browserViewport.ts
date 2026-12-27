import type { PaneBounds } from './embeddedBrowser';

/** Con qué tamaño se ve la página. `panel`: lo que mida el panel, como hasta ahora. */
export type ViewportId = 'panel' | 'phone' | 'tablet' | 'desktop';

export const VIEWPORTS: { id: ViewportId; label: string; size: { width: number; height: number } | null }[] = [
  { id: 'panel', label: 'El del panel', size: null },
  { id: 'phone', label: 'Móvil', size: { width: 375, height: 812 } },
  { id: 'tablet', label: 'Tablet', size: { width: 768, height: 1024 } },
  { id: 'desktop', label: 'Escritorio', size: { width: 1280, height: 800 } },
];

/** El zoom más chico que acepta el lado nativo (`browser_set_zoom`). */
const MIN_ZOOM = 0.1;

/**
 * Dónde va la página en el panel y con cuánto zoom. Un tamaño más grande que el panel se achica
 * entero, en vez de recortarse: la página sigue creyendo que mide lo elegido.
 */
export function viewportFrame(pane: PaneBounds, id: ViewportId): { bounds: PaneBounds; zoom: number } {
  const size = VIEWPORTS.find((viewport) => viewport.id === id)?.size;
  if (!size) return { bounds: pane, zoom: 1 };
  const zoom = Math.max(MIN_ZOOM, Math.min(1, pane.width / size.width, pane.height / size.height));
  const width = Math.max(1, Math.round(size.width * zoom));
  const height = Math.max(1, Math.round(size.height * zoom));
  return {
    bounds: { x: pane.x + Math.round((pane.width - width) / 2), y: pane.y + Math.round((pane.height - height) / 2), width, height },
    zoom,
  };
}

/** El puerto de un servidor de esta compu, o `null` si la página es de otro lado. */
export function localServerPort(url: string | null): number | null {
  if (!url || !URL.canParse(url)) return null;
  const { protocol, hostname, port } = new URL(url);
  if (protocol !== 'http:' && protocol !== 'https:') return null;
  if (hostname !== 'localhost' && hostname !== '127.0.0.1' && !hostname.endsWith('.localhost')) return null;
  return port ? Number(port) : protocol === 'https:' ? 443 : 80;
}

const KEEP_KEY = 'daimon.browser.keepCookies';

/** Si el Navegador guarda las cookies al cerrarse. De fábrica, sí. */
export function readKeepCookies(): boolean {
  try {
    return localStorage.getItem(KEEP_KEY) !== '0';
  } catch {
    return true;
  }
}

export function saveKeepCookies(keep: boolean): void {
  try {
    localStorage.setItem(KEEP_KEY, keep ? '1' : '0');
  } catch {
    // Sin almacenamiento vale hasta cerrar la ventana.
  }
}
