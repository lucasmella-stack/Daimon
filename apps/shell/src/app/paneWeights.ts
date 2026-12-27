import { PANE_ORDER, type PaneId } from './paneStack';

export type PaneWeights = Partial<Record<PaneId, number>>;

/** Alto mínimo de una ventana al arrastrar: su encabezado y un poco de contenido. */
export const MIN_PANE_PX = 72;

const weightOf = (weights: PaneWeights, pane: PaneId) => weights[pane] ?? 1;

/**
 * Lo que venga de `localStorage`, reducido a pesos que sirven: números
 * finitos y positivos de ventanas que existen. Un `0`, un negativo o un texto
 * dejaban una ventana trabada en alto cero, y arrastrar ya no la recuperaba.
 */
export function sanitizeWeights(raw: unknown): PaneWeights {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const source = raw as Record<string, unknown>;
  const out: PaneWeights = {};
  for (const pane of PANE_ORDER) {
    const value = source[pane];
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) out[pane] = value;
  }
  return out;
}

/**
 * La parte del alto que le toca a una ventana entre las abiertas: entre todas
 * suman 1. Con `flex-grow` crudo, pesos que suman menos de 1 no llenan la
 * columna: un Resumen achicado a 0,088 y después solo ocupaba el 9 % del alto.
 */
export function shareOf(weights: PaneWeights, open: PaneId[], pane: PaneId): number {
  const total = open.reduce((sum, id) => sum + weightOf(weights, id), 0);
  return total > 0 ? weightOf(weights, pane) / total : 1;
}

/**
 * Pasa alto de una ventana a su vecina de abajo (delta > 0 agranda la de
 * arriba). El alto de la columna se reparte por peso entre las ventanas
 * abiertas, así que un delta en píxeles se convierte a peso con la escala de
 * la columna. Ninguna de las dos baja de `MIN_PANE_PX`: arrastrar de más no
 * hace desaparecer una ventana, la deja en su mínimo.
 */
export function resizePair(
  weights: PaneWeights,
  open: PaneId[],
  upper: PaneId,
  lower: PaneId,
  deltaPx: number,
  columnPx: number,
): PaneWeights {
  const total = open.reduce((sum, pane) => sum + weightOf(weights, pane), 0);
  if (columnPx <= 0 || total <= 0) return weights;
  const pxPerWeight = columnPx / total;
  const upperPx = weightOf(weights, upper) * pxPerWeight;
  const lowerPx = weightOf(weights, lower) * pxPerWeight;
  const pair = upperPx + lowerPx;
  const nextUpperPx = Math.min(pair - MIN_PANE_PX, Math.max(MIN_PANE_PX, upperPx + deltaPx));
  if (pair < MIN_PANE_PX * 2) return weights;
  return {
    ...weights,
    [upper]: nextUpperPx / pxPerWeight,
    [lower]: (pair - nextUpperPx) / pxPerWeight,
  };
}
