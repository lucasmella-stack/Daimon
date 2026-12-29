import { useEffect } from 'react';

import { logger } from '../app/logger';
import { listProviderConnections, type ProviderConnection } from '../app/providerConnectionsApi';
import { useLastSeen } from './useLastSeen';

/**
 * Conexiones de proveedor conocidas por el host, para que `modelRefFor`
 * pueda mapear el modelo cloud elegido en el editor a su conexión dueña.
 *
 * No reintenta: si el host no responde valen las últimas que se supieron, y sin ninguna el editor
 * manda `cloud` (la conexión activa, con su modelo por defecto).
 */
export function useProviderConnections(): ProviderConnection[] {
  const [connections, seeConnections] = useLastSeen<ProviderConnection[]>('connections', []);

  useEffect(() => {
    let cancelled = false;

    listProviderConnections()
      .then((wire) => {
        if (!cancelled) seeConnections(wire.connections);
      })
      .catch((cause: unknown) => {
        // No se traga: sin conexiones el editor degrada a `cloud` en vez de
        // `connection:<id>`, y eso tiene que poder verse en consola.
        if (!cancelled) {
          logger.warn('No se pudieron leer las conexiones de proveedor:', cause);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [seeConnections]);

  return connections;
}
