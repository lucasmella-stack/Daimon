import { describe, expect, it } from 'vitest';

import { resizeArgos, sanitizeArgosSizes, type ArgosSizes, argosLayout, ARGOS_DAIMON_MIN_HEIGHT, ARGOS_MIN_HEIGHT, ARGOS_MIN_WIDTH, type ArgosLayout, type Rect } from './argosLayout';
import type { PaneId } from './paneStack';

const CUBES: PaneId[] = ['summary', 'terminal', 'diff', 'browser', 'folder', 'git'];
const layout = (open: PaneId[], width = 1120, height = 780, panes = CUBES) => argosLayout({ width, height, panes, open })!;
const node = (l: ArgosLayout, pane: PaneId) => l.nodes.find((n) => n.pane === pane)!;
const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('argosLayout', () => {
  it('sin pantallas abiertas: un cubo por panel a los dos lados y la charla en el medio', () => {
    const l = layout([]);
    expect(l.nodes.map((n) => n.pane).sort()).toEqual([...CUBES].sort());
    expect(l.nodes.every((n) => !n.open && n.rect.w === n.rect.h)).toBe(true);
    expect(node(l, 'terminal').rect.x).toBeLessThan(l.chat.x);
    expect(node(l, 'browser').rect.x).toBeGreaterThan(l.chat.x + l.chat.w);
  });

  it('nada se pisa ni se sale, con cualquier combinación y tamaño', () => {
    const all: PaneId[] = [...CUBES, 'files'];
    for (const [w, h] of [[ARGOS_MIN_WIDTH, ARGOS_MIN_HEIGHT], [900, 600], [1060, 700], [1120, 780], [1600, 1000], [2500, 1300]] as const) {
      for (let mask = 0; mask < 1 << all.length; mask++) {
        const open = all.filter((_, i) => mask & (1 << i));
        const l = argosLayout({ width: w, height: h, panes: all, open })!;
        const rects = [l.chat, ...l.nodes.map((n) => n.rect)];
        for (const [i, r] of rects.entries()) {
          expect(r.x >= 0 && r.y >= 0 && r.x + r.w <= w + 0.5 && r.y + r.h <= h + 0.5, `${w}x${h} ${open} fuera`).toBe(true);
          for (const other of rects.slice(i + 1)) if (overlap(r, other)) throw new Error(`${w}x${h} ${open}: se pisan`);
        }
        expect(l.chat.w).toBeGreaterThanOrEqual(340);
        for (const n of l.nodes) if (n.open) expect(Math.min(n.rect.w / 300, n.rect.h / 200)).toBeGreaterThanOrEqual(1);
      }
    }
  });

  const drag = (open: PaneId[], key: keyof ArgosSizes, dx: number, dy = 0, width = 1600) => {
    const start = argosLayout({ width, height: 780, panes: CUBES, open })!;
    const sizes = resizeArgos(start, start.handles.find((h) => h.key === key)!, dx, dy, width);
    return { start, sizes, end: argosLayout({ width, height: 780, panes: CUBES, open, sizes })! };
  };

  it('tirar del borde de un lado lo agranda a costa de la charla y no mueve el otro', () => {
    const { start, end } = drag(['terminal', 'browser'], 'right', -60);
    expect(node(end, 'browser').rect.w).toBeCloseTo(node(start, 'browser').rect.w + 60);
    expect(end.chat.w).toBeCloseTo(start.chat.w - 60);
    expect(node(end, 'terminal').rect.w).toBeCloseTo(node(start, 'terminal').rect.w);
  });

  it('tirar de más se frena: ni la charla ni la pantalla bajan de su mínimo', () => {
    expect(drag(['terminal', 'browser'], 'left', 5000).end.chat.w).toBeCloseTo(340);
    expect(node(drag(['terminal'], 'left', -5000).end, 'terminal').rect.w).toBeCloseTo(300);
    expect(node(drag(['terminal', 'git'], 'leftSplit', 0, 5000).end, 'git').rect.h).toBeCloseTo(200);
  });

  it('entre dos pantallas del mismo lado se reparte el alto', () => {
    const { start, end } = drag(['browser', 'folder'], 'rightSplit', 0, 80);
    expect(node(end, 'browser').rect.h).toBeCloseTo(node(start, 'browser').rect.h + 80);
    expect(node(end, 'folder').rect.h).toBeCloseTo(node(start, 'folder').rect.h - 80);
  });

  it('con tamaños elegidos tampoco se pisa ni se sale nada, aunque la ventana se achique', () => {
    for (const w of [ARGOS_MIN_WIDTH, 900, 1048, 1120, 1600]) for (const left of [0.01, 0.4, 0.95]) for (const right of [0.01, 0.5, 0.95]) for (const share of [0.01, 0.99]) {
      const l = argosLayout({ width: w, height: 700, panes: CUBES, open: ['terminal', 'git', 'browser', 'folder'], sizes: { left, right, leftSplit: share, rightSplit: share } })!;
      const rects = [l.chat, ...l.nodes.map((n) => n.rect)];
      for (const [i, r] of rects.entries()) {
        expect(r.x >= 0 && r.y >= 0 && r.x + r.w <= w + 0.5 && r.y + r.h <= 700.5).toBe(true);
        for (const other of rects.slice(i + 1)) expect(overlap(r, other), `${w} ${left} ${right}`).toBe(false);
      }
      expect(l.chat.w).toBeGreaterThan(339.9);
      for (const n of l.nodes) if (n.open) expect(Math.min(n.rect.w / 300, n.rect.h / 200)).toBeGreaterThan(0.999);
    }
  });

  it('un tamaño guardado roto se descarta', () => {
    expect(sanitizeArgosSizes({ left: 'x', right: -1, leftSplit: 0.4, rightSplit: 7 })).toEqual({ leftSplit: 0.4 });
    expect(sanitizeArgosSizes(null)).toEqual({});
  });

  it('con más pantallas de las que entran en un lado, quedan las últimas y las otras vuelven a cubo', () => {
    const l = layout(['terminal', 'diff', 'git']);
    expect(node(l, 'terminal').open).toBe(false);
    expect(node(l, 'diff').open).toBe(true);
    expect(node(l, 'git').open).toBe(true);
  });

  it('en una ventana baja va una por lado: dos quedarían aplastadas', () => {
    const l = layout(['terminal', 'diff'], 1120, 480);
    expect(l.nodes.filter((n) => n.open).map((n) => n.pane)).toEqual(['diff']);
  });

  it('si no entran los dos lados, manda el de la última que se abrió', () => {
    const l = layout(['terminal', 'browser'], 900);
    expect(node(l, 'terminal').open).toBe(false);
    expect(node(l, 'browser').open).toBe(true);
  });

  it('en una ventana muy baja tampoco hay tablero: las pantallas no se podrían usar', () => {
    expect(argosLayout({ width: 1200, height: ARGOS_MIN_HEIGHT - 1, panes: CUBES, open: [] })).toBeNull();
  });

  it('en un lugar angosto no hay tablero: queda la vista de siempre', () => {
    expect(argosLayout({ width: ARGOS_MIN_WIDTH - 1, height: 800, panes: CUBES, open: [] })).toBeNull();
  });

  it('cada panel tiene su cable, de la charla a su borde', () => {
    const l = layout(['terminal']);
    expect(l.cables.map((c) => c.pane).sort()).toEqual([...CUBES].sort());
    const cable = l.cables.find((c) => c.pane === 'terminal')!;
    const { rect } = node(l, 'terminal');
    expect(cable.from.x).toBe(l.chat.x);
    expect(cable.to).toEqual({ x: rect.x + rect.w, y: rect.y + rect.h / 2 });
    expect(cable.d.startsWith(`M${cable.from.x},${cable.from.y}`)).toBe(true);
    expect(cable.d).not.toContain('NaN');
  });

  describe('el rincón de Daimon', () => {
    const all: PaneId[] = [...CUBES, 'files', 'vault'];

    it('ni cerrado ni abierto pisa una pantalla o un cubo: el Navegador lo taparía', () => {
      for (const [w, h] of [[ARGOS_MIN_WIDTH, ARGOS_DAIMON_MIN_HEIGHT], [900, 640], [1120, 780], [1600, 1000]] as const) {
        for (const daimon of ['node', 'open'] as const) for (let mask = 0; mask < 1 << all.length; mask++) {
          const open = all.filter((_, i) => mask & (1 << i));
          const l = argosLayout({ width: w, height: h, panes: all, open, daimon })!;
          const mine = [l.daimon!.node, ...(l.daimon!.block ? [l.daimon!.block] : [])];
          expect(mine.length).toBe(daimon === 'open' ? 2 : 1);
          for (const r of mine) {
            if (r.x < 0 || r.y < 0 || r.x + r.w > w || r.y + r.h > h) throw new Error(`${w}x${h} ${open}: Daimon fuera`);
            for (const n of l.nodes) if (overlap(r, n.rect)) throw new Error(`${w}x${h} ${daimon} ${open}: pisa ${n.pane}`);
            if (overlap(r, l.chat)) throw new Error(`${w}x${h} ${daimon} ${open}: tapa la charla`);
          }
          expect(l.chat.w).toBeGreaterThan(339.9);
          for (const n of l.nodes) if (n.open && n.rect.h < 199.9) throw new Error(`${w}x${h} ${daimon} ${open}: ${n.pane} bajita`);
        }
      }
    });

    it('abrirlo sólo acorta el lado derecho', () => {
      const place = (daimon: 'node' | 'open') => argosLayout({ width: 1600, height: 1000, panes: CUBES, open: ['terminal', 'browser'], daimon })!;
      expect(node(place('open'), 'browser').rect.h).toBeLessThan(node(place('node'), 'browser').rect.h);
      expect(node(place('open'), 'terminal').rect).toEqual(node(place('node'), 'terminal').rect);
      expect(place('open').chat).toEqual(place('node').chat);
    });

    it('angosta, abierto manda él: la pantalla del otro lado espera en su cubo', () => {
      const l = argosLayout({ width: 930, height: 616, panes: CUBES, open: ['terminal'], daimon: 'open' })!;
      expect(node(l, 'terminal').open).toBe(false);
      expect(l.daimon!.block!.w).toBeGreaterThan(400);
    });

    it('en una ventana baja no hay nodo, y el tablero queda como siempre', () => {
      const low = { width: 1120, height: ARGOS_DAIMON_MIN_HEIGHT - 1, panes: CUBES, open: [] };
      expect(argosLayout({ ...low, daimon: 'node' })).toEqual(argosLayout(low));
      expect(argosLayout(low)!.daimon).toBeNull();
    });
  });
});
