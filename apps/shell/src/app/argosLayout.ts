import type { PaneId } from './paneStack';

/**
 * Dónde va cada cosa en el modo Argos: la charla en el medio y, a los costados, cada panel del
 * Editor como un cubo o, abierto, como una pantalla; todos con su cable. Sólo cuentas: los paneles
 * se ubican con estas medidas en vez de rearmarse, así la Terminal y el Navegador no se reinician.
 */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Point {
  x: number;
  y: number;
}
export interface ArgosNode {
  pane: PaneId;
  rect: Rect;
  open: boolean;
}
export interface ArgosCable {
  pane: PaneId;
  d: string;
  from: Point;
  to: Point;
}
/** Los tamaños elegidos tirando de los bordes: anchos, en partes del tablero, y el alto de la de arriba. */
const SIZE_KEYS = ['left', 'right', 'leftSplit', 'rightSplit'] as const;
export type ArgosSizes = Partial<Record<(typeof SIZE_KEYS)[number], number>>;
/** Un borde del que se tira: el que da a la charla cambia el ancho; entre dos pantallas, el alto. */
export interface ArgosHandle {
  key: keyof ArgosSizes;
  side: 'left' | 'right';
  axis: 'x' | 'y';
  rect: Rect;
}
export interface ArgosLayout {
  chat: Rect;
  nodes: ArgosNode[];
  cables: ArgosCable[];
  handles: ArgosHandle[];
  /** El rincón de Daimon: su nodo y, abierto, el lugar del monitor con su caja. `null` si no entra. */
  daimon: { node: Rect; block: Rect | null } | null;
}

/** De arriba hacia abajo. Un `PaneId` nuevo sin costado no compila: si no, faltaría sin aviso. */
const SIDE_OF: Record<PaneId, 'left' | 'right'> = {
  terminal: 'left',
  diff: 'left',
  git: 'left',
  vault: 'left',
  browser: 'right',
  folder: 'right',
  files: 'right',
  summary: 'right',
};
const panesOn = (side: 'left' | 'right') => (Object.keys(SIDE_OF) as PaneId[]).filter((pane) => SIDE_OF[pane] === side);
const SIDES = [panesOn('left'), panesOn('right')];

const PAD = 16;
const CUBE = 56;
const GAP = 14;
/** El pasillo entre la charla y cada costado, por donde van los cables. */
const LANE = 44;
const MIN_CHAT = 340;
const MIN_SCREEN = 300;
const MIN_SCREEN_HEIGHT = 200;
const MAX_PER_SIDE = 2;
/** La charla es un poco más ancha que una pantalla. */
const CHAT_WEIGHT = 1.1;
const CORNER = 9;
/** Lo que se agarra de un borde: casi todo afuera, para no tapar la barra de scroll ni lo que hay adentro. */
const GRIP_OUT = 7;
const GRIP_IN = 2;
const GRIP = GRIP_OUT + GRIP_IN;

/** El nodo de Daimon, al pie del costado derecho. */
const DAIMON = { w: 62, h: 47 };
/** El monitor con sus teclas y la caja. De alto, el globo lleno (cuatro renglones) sobre el renglón de escribir: 194 px. */
const DAIMON_BLOCK = { w: 434, h: 204 };
const DAIMON_CORD = 20;

const FRAME = 2 * PAD + 2 * LANE;
export const ARGOS_MIN_WIDTH = FRAME + MIN_CHAT + MIN_SCREEN + CUBE;
/** Una pantalla y los cubos del costado más poblado. */
const MOST = Math.max(...SIDES.map((side) => side.length));
export const ARGOS_MIN_HEIGHT = 2 * PAD + (MOST - 1) * (CUBE + GAP) + MIN_SCREEN_HEIGHT;
/** Con menos alto, Daimon abierto pisaría los cubos: ahí no hay nodo. */
export const ARGOS_DAIMON_MIN_HEIGHT = 2 * PAD + MOST * (CUBE + GAP) + DAIMON.h + DAIMON_CORD + DAIMON_BLOCK.h;
const BOTH_SIDES_WIDTH = FRAME + MIN_CHAT + 2 * MIN_SCREEN;

/** Camino en ángulo recto con las esquinas redondeadas, como una pista de circuito. */
function track(points: readonly Point[]): string {
  let d = `M${points[0]!.x},${points[0]!.y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const at = points[i]!;
    const toward = (other: Point): string => {
      const length = Math.hypot(other.x - at.x, other.y - at.y) || 1;
      const reach = Math.min(CORNER, length / 2) / length;
      return `${at.x + (other.x - at.x) * reach},${at.y + (other.y - at.y) * reach}`;
    };
    d += `L${toward(points[i - 1]!)}Q${at.x},${at.y} ${toward(points[i + 1]!)}`;
  }
  const end = points.at(-1)!;
  return `${d}L${end.x},${end.y}`;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Lo guardado, reducido a partes entre 0 y 1: un valor roto no puede dejar una pantalla sin tamaño. */
export function sanitizeArgosSizes(raw: unknown): ArgosSizes {
  const source = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const sizes: ArgosSizes = {};
  for (const key of SIZE_KEYS) {
    const value = source[key];
    if (typeof value === 'number' && value > 0 && value < 1) sizes[key] = value;
  }
  return sizes;
}

/** Los tamaños al tirar de un borde, medidos desde el tablero como estaba al agarrarlo. */
export function resizeArgos(start: ArgosLayout, handle: ArgosHandle, dx: number, dy: number, width: number): ArgosSizes {
  const openOn = (side: 'left' | 'right') => start.nodes.filter((node) => node.open && SIDE_OF[node.pane] === side);
  if (handle.axis === 'y') {
    const [upper, lower] = openOn(handle.side);
    if (!upper || !lower) return {};
    const both = upper.rect.h + lower.rect.h;
    return { [handle.key]: clamp(upper.rect.h + dy, MIN_SCREEN_HEIGHT, both - MIN_SCREEN_HEIGHT) / both };
  }
  // También el del otro lado: si seguía en su tamaño de fábrica, se movía mientras se tiraba de este.
  const sizes: ArgosSizes = {};
  for (const side of ['left', 'right'] as const) {
    const screen = openOn(side)[0]?.rect.w;
    if (screen === undefined) continue;
    const grown = side !== handle.side ? 0 : side === 'left' ? dx : -dx;
    sizes[side] = clamp(screen + grown, MIN_SCREEN, screen + start.chat.w - MIN_CHAT) / width;
  }
  return sizes;
}

/** Cuántas pantallas entran en un costado sin que queden bajitas. Ninguna, sólo si Daimon abierto les saca el lugar. */
function fits(height: number, count: number): number {
  for (let shown = MAX_PER_SIDE; shown > 0; shown--) {
    const free = height - 2 * PAD - (count - 1) * GAP - (count - shown) * CUBE;
    if (free / shown >= MIN_SCREEN_HEIGHT) return shown;
  }
  return 0;
}

/**
 * `open` va de la más vieja a la última que se abrió: si no entran todas, quedan las últimas y las
 * otras se ven como cubo (siguen vivas). `null` si no hay lugar para un tablero.
 *
 * Daimon tiene su franja al pie de la derecha y las pantallas de ese lado se acortan: el Navegador es
 * una webview que se dibuja encima de la página, y lo que flotara sobre él no se vería.
 */
export function argosLayout({ width, height, panes, open, sizes = {}, daimon = null }: {
  width: number;
  height: number;
  panes: readonly PaneId[];
  open: readonly PaneId[];
  sizes?: ArgosSizes;
  daimon?: 'node' | 'open' | null;
}): ArgosLayout | null {
  if (width < ARGOS_MIN_WIDTH || height < ARGOS_MIN_HEIGHT) return null;
  const sides = SIDES.map((side) => side.filter((pane) => panes.includes(pane) || open.includes(pane)));
  const last = open.at(-1);
  const withDaimon = height >= ARGOS_DAIMON_MIN_HEIGHT ? daimon : null;
  const daimonOpen = withDaimon === 'open';
  const foot = withDaimon === null ? 0 : DAIMON.h + GAP + (daimonOpen ? DAIMON_CORD + DAIMON_BLOCK.h : 0);
  const footOf = (index: number) => (index === 1 ? foot : 0);
  const shown = sides.map((side, index) => {
    // Daimon abierto ocupa la derecha: si no entran los dos lados, se queda él.
    if (width < BOTH_SIDES_WIDTH && (daimonOpen ? index === 0 : last && !side.includes(last))) return [];
    const most = fits(height - footOf(index), side.length);
    return most === 0 ? [] : open.filter((pane) => side.includes(pane)).slice(-most);
  });

  /** Un costado con pantallas, o el derecho con Daimon abierto: su caja no puede tapar la charla. */
  const wide = shown.map((side, index) => side.length > 0 || (index === 1 && daimonOpen));
  const openSides = wide.filter(Boolean).length;
  const free = width - FRAME - CUBE * (2 - openSides);
  const screen = openSides === 0 ? 0 : Math.min(free / (openSides + CHAT_WEIGHT), (free - MIN_CHAT) / openSides);
  const wanted = shown.map((side, index) => {
    const chosen = sizes[index === 0 ? 'left' : 'right'];
    const least = index === 1 && daimonOpen ? Math.max(MIN_SCREEN, DAIMON_BLOCK.w - LANE + GAP) : MIN_SCREEN;
    if (side.length === 0) return least;
    return Math.max(least, chosen ? chosen * width : screen);
  });
  // Si lo elegido ya no entra (ventana más chica, o se abrió el otro lado), ceden según lo que les sobra.
  const spare = wanted.map((size) => size - MIN_SCREEN);
  const spareAll = spare[0]! + spare[1]!;
  const fit = spareAll > 0 ? Math.min(1, (free - MIN_CHAT - openSides * MIN_SCREEN) / spareAll) : 1;
  const sideWidth = shown.map((_, index) => (wide[index] ? MIN_SCREEN + spare[index]! * fit : CUBE));
  const chat: Rect = {
    x: PAD + sideWidth[0]! + LANE,
    y: PAD,
    w: width - FRAME - sideWidth[0]! - sideWidth[1]!,
    h: height - 2 * PAD,
  };

  const nodes: ArgosNode[] = [];
  const cables: ArgosCable[] = [];
  const handles: ArgosHandle[] = [];
  sides.forEach((side, index) => {
    const right = index === 1;
    const visible = shown[index]!;
    const cubes = side.length - visible.length;
    const gaps = Math.max(0, side.length - 1) * GAP;
    const room = chat.h - footOf(index);
    const screens = room - gaps - cubes * CUBE;
    const name = right ? 'right' : 'left';
    const split = sizes[`${name}Split`];
    const upper = visible.length === 2 && split ? clamp(split * screens, MIN_SCREEN_HEIGHT, screens - MIN_SCREEN_HEIGHT) : screens / visible.length;
    // Sólo cubos: juntos, a media altura.
    let y = visible.length > 0 ? PAD : PAD + Math.max(0, (room - gaps - cubes * CUBE) / 2);
    side.forEach((pane, i) => {
      const isOpen = visible.includes(pane);
      const first = side.findIndex((other) => visible.includes(other)) === i;
      const w = isOpen ? sideWidth[index]! : CUBE;
      const h = !isOpen ? CUBE : first ? upper : screens - upper;
      // Los cubos se arriman al borde de afuera… salvo con pantallas al lado, que quedan contra el cable.
      const x = right ? chat.x + chat.w + LANE : PAD + sideWidth[0]! - w;
      const rect: Rect = { x, y, w, h };
      nodes.push({ pane, rect, open: isOpen });
      y += h + GAP;
      if (isOpen) {
        const edge = right ? x - GRIP_OUT : x + w - GRIP_IN;
        handles.push({ key: name, side: name, axis: 'x', rect: { x: edge, y: rect.y, w: GRIP, h } });
        if (visible.length === 2) {
          const line = first ? rect.y + h - GRIP_IN : rect.y - GRIP_OUT;
          handles.push({ key: `${name}Split`, side: name, axis: 'y', rect: { x, y: line, w, h: GRIP } });
        }
      }

      const from: Point = { x: right ? chat.x + chat.w : chat.x, y: chat.y + chat.h * (0.18 + (0.64 * (i + 1)) / (side.length + 1)) };
      const to: Point = { x: right ? rect.x : rect.x + rect.w, y: rect.y + rect.h / 2 };
      // Cada cable dobla en su carril, para que no se crucen: los que suben, de adentro hacia afuera.
      const order = to.y < from.y ? i : side.length - 1 - i;
      const bend = from.x + (to.x - from.x) * (0.25 + (0.5 * (order + 1)) / (side.length + 1));
      cables.push({ pane, from, to, d: track([from, { x: bend, y: from.y }, { x: bend, y: to.y }, to]) });
    });
    if (visible.length > 0) {
      const edge = right ? chat.x + chat.w - GRIP_IN : chat.x - GRIP_OUT;
      handles.push({ key: name, side: name, axis: 'x', rect: { x: edge, y: chat.y, w: GRIP, h: chat.h } });
    }
  });
  const node: Rect = { x: width - PAD - DAIMON.w, y: height - PAD - DAIMON.h, ...DAIMON };
  const blockWidth = Math.min(DAIMON_BLOCK.w, sideWidth[1]! + LANE - GAP);
  const block: Rect = { x: width - PAD - blockWidth, y: node.y - DAIMON_CORD - DAIMON_BLOCK.h, w: blockWidth, h: DAIMON_BLOCK.h };
  return {
    chat,
    nodes,
    cables,
    handles,
    daimon: withDaimon === null ? null : { node, block: daimonOpen ? block : null },
  };
}
