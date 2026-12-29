import { useEffect } from 'react';

import { onChosenModels } from '../app/chosenModels';
import { fetchJson } from '../app/http';
import { logger } from '../app/logger';
import { notify } from '../app/notify';
import type { ProviderModelList } from '../app/providerModels';
import { modelLabel, rememberModelNames } from '../app/providers/modelNames';
import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';
import { useLastSeen } from './useLastSeen';

/** Una app abierta días tiene que enterarse igual; el host además guarda la lista una hora. */
const REFRESH_ON_FOCUS_MS = 10 * 60 * 1000;

/** Los modelos que no estaban la última vez. La primera vez sólo aprende: todos serían "nuevos". */
function modelsNotSeenBefore(provider: string, models: string[]): string[] {
  const key = `daimon.models-seen.${provider}`;
  try {
    const raw = localStorage.getItem(key);
    const seen = raw ? (JSON.parse(raw) as string[]) : null;
    localStorage.setItem(key, JSON.stringify([...new Set([...(seen ?? []), ...models])]));
    return seen ? models.filter((model) => !seen.includes(model)) : [];
  } catch {
    return [];
  }
}

/**
 * Los modelos que ofrece el proveedor de la nube activo (el host se los pide a
 * su API y los guarda una hora). Se vuelve a preguntar al cambiar de proveedor
 * y al volver a la ventana, y un modelo que aparece se avisa una vez: elegirlo
 * lo decide la persona, porque puede salir más caro.
 * Sin respuesta vale la última que dio ese proveedor; si nunca dio una, `null`: la lista de Nube queda como la tabla.
 */
export function useProviderModels(
  enabled: boolean,
  provider: string | undefined,
  refreshOnFocusMs = REFRESH_ON_FOCUS_MS,
): ProviderModelList | null {
  const [seen, see] = useLastSeen<{ asked: string; list: ProviderModelList } | null>('cloud-models', null);

  useEffect(() => {
    if (!enabled || !provider) return;
    let alive = true;
    let askedAt = 0;
    const ask = () => {
      askedAt = Date.now();
      fetchJson<ProviderModelList>(`${LOCAL_HOST_BASE_URL}/v1/cloud/models`, {
        fallbackError: 'No se pudo leer la lista de modelos del proveedor',
      })
        .then((data) => {
          if (!alive) return;
          rememberModelNames(data.names);
          see(Array.isArray(data.models) ? { asked: provider, list: data } : null);
          // La tabla escrita a mano no es lo que el proveedor ofrece: no cuenta como novedad. Tampoco
          // la lista de los tildados (16/12): un modelo que la persona tildó no es nuevo del proveedor.
          if (!Array.isArray(data.models) || (data.source !== 'provider' && data.source !== 'cache') || data.chosen) return;
          const fresh = modelsNotSeenBefore(provider, data.models);
          if (fresh.length > 0) {
            notify(`Modelo nuevo disponible: ${fresh.map(modelLabel).join(', ')}. Lo elegís en el selector.`);
          }
        })
        .catch((err: unknown) => {
          logger.warn('Modelos del proveedor:', err);
        });
    };
    ask();
    const onFocus = () => {
      if (Date.now() - askedAt >= refreshOnFocusMs) ask();
    };
    window.addEventListener('focus', onFocus);
    // Se eligieron modelos (en la cajita o pidiéndoselo a Daimon): se vuelve a pedir ya.
    const stopChosen = onChosenModels(ask);
    return () => {
      alive = false;
      window.removeEventListener('focus', onFocus);
      stopChosen();
    };
  }, [enabled, provider, refreshOnFocusMs, see]);

  // La lista del proveedor anterior no se mezcla con el nuevo mientras llega la suya.
  return enabled && seen && seen.asked === provider ? seen.list : null;
}
