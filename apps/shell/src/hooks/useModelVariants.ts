import { useEffect, useState } from 'react';

import { fetchJson } from '../app/http';
import { logger } from '../app/logger';
import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';

/** Una pregunta por modelo por sesión: las variantes no cambian mientras la app está abierta. */
const cache = new Map<string, string[]>();

/**
 * Las variantes de razonamiento que el modelo tiene de verdad, según el host.
 * Mientras no contesta (o si no contesta), ninguna: mejor no mostrar el
 * selector que mostrar niveles que el modelo no tiene.
 */
export function useModelVariants(modelId: string | undefined): string[] {
  const [variants, setVariants] = useState<string[]>(() => (modelId ? cache.get(modelId) ?? [] : []));

  useEffect(() => {
    if (!modelId) {
      setVariants([]);
      return;
    }
    const known = cache.get(modelId);
    if (known) {
      setVariants(known);
      return;
    }
    // Las del modelo anterior no son de éste: nada hasta que conteste.
    setVariants([]);
    let alive = true;
    fetchJson<{ variants?: unknown }>(
      `${LOCAL_HOST_BASE_URL}/v1/reasoning/variants?model=${encodeURIComponent(modelId)}`,
      { fallbackError: 'No se pudieron leer las variantes de razonamiento' },
    )
      .then((data) => {
        const list = Array.isArray(data.variants) ? data.variants.filter((v): v is string => typeof v === 'string') : [];
        cache.set(modelId, list);
        if (alive) setVariants(list);
      })
      .catch((err: unknown) => {
        // Sin host no hay variantes: el selector no aparece y el pedido sale en Default.
        logger.warn('Variantes de razonamiento:', err);
        if (alive) setVariants([]);
      });
    return () => {
      alive = false;
    };
  }, [modelId]);

  return variants;
}

/** Para los tests. */
export function clearVariantCache(): void {
  cache.clear();
}
