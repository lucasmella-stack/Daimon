import { useCallback, useEffect, useRef, useState } from 'react';

import { listModelTags, type ModelTagAssignments } from '../app/modelTagsApi';
import { messageOf } from '../app/errorText';

export interface ModelTagsState {
  /** Las dos etiquetas con su destino; null mientras no llegaron o si falló. */
  tags: ModelTagAssignments | null;
  /** Por qué falló la última lectura; null si anduvo. */
  error: string | null;
  /** Vuelve a leer: las etiquetas se cambian en Cerebro → Modelos. */
  refresh: () => void;
}

/**
 * Las etiquetas de modelo según el host, para el selector del editor.
 *
 * Se leen al montar y cada vez que se pide `refresh` (al abrir el selector):
 * una etiqueta reasignada en el Cerebro tiene que verse sin recargar. Un
 * fallo no se traga: queda en `error` y el selector lo muestra en cada fila.
 */
export function useModelTags(): ModelTagsState {
  const [tags, setTags] = useState<ModelTagAssignments | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);

  const refresh = useCallback(() => {
    listModelTags().then(
      (wire) => {
        if (!alive.current) return;
        setTags(wire.tags);
        setError(null);
      },
      (cause: unknown) => {
        if (!alive.current) return;
        setTags(null);
        setError(messageOf(cause));
      },
    );
  }, []);

  useEffect(() => {
    alive.current = true;
    refresh();
    return () => {
      alive.current = false;
    };
  }, [refresh]);

  return { tags, error, refresh };
}
