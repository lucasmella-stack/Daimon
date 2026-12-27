import { useCallback, useState } from 'react';

import { logger } from './logger';

/**
 * El orden de los bloques del Resumen, que la persona cambia arrastrándolos
 *. Uno para toda la app, guardado en esta máquina.
 */
export type SummarySection = 'entorno' | 'contexto' | 'conectores' | 'resultados' | 'cambios' | 'tareas';

export const DEFAULT_SUMMARY_ORDER: SummarySection[] = [
  'entorno',
  'contexto',
  'conectores',
  'resultados',
  'cambios',
  'tareas',
];

const KEY = 'daimon.summary.order';

/** Lo guardado, limpio: sin repetidos ni desconocidos, y con los que falten al final. Nunca se pierde un bloque. */
export function normalizeOrder(raw: unknown): SummarySection[] {
  const saved = Array.isArray(raw) ? raw : [];
  const valid = saved.filter(
    (id, index): id is SummarySection =>
      DEFAULT_SUMMARY_ORDER.includes(id as SummarySection) && saved.indexOf(id) === index,
  );
  return [...valid, ...DEFAULT_SUMMARY_ORDER.filter((id) => !valid.includes(id))];
}

/** Saca `from` y lo pone en el lugar de `to`: queda antes si subía, después si bajaba. */
export function moveSection(order: SummarySection[], from: SummarySection, to: SummarySection): SummarySection[] {
  if (from === to) return order;
  const rest = order.filter((id) => id !== from);
  const at = rest.indexOf(to);
  const goingDown = order.indexOf(from) < order.indexOf(to);
  return [...rest.slice(0, goingDown ? at + 1 : at), from, ...rest.slice(goingDown ? at + 1 : at)];
}

function readOrder(): SummarySection[] {
  try {
    const raw = localStorage.getItem(KEY);
    return normalizeOrder(raw ? JSON.parse(raw) : null);
  } catch (cause) {
    logger.warn('No se pudo leer el orden del Resumen:', cause);
    return DEFAULT_SUMMARY_ORDER;
  }
}

export function useSummaryOrder(): [SummarySection[], (from: SummarySection, to: SummarySection) => void] {
  const [order, setOrder] = useState(readOrder);
  const move = useCallback((from: SummarySection, to: SummarySection) => {
    setOrder((current) => {
      const next = moveSection(current, from, to);
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch (cause) {
        // Se mueve igual; sólo no queda guardado para la próxima.
        logger.warn('No se pudo guardar el orden del Resumen:', cause);
      }
      return next;
    });
  }, []);
  return [order, move];
}
