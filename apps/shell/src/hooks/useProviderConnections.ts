import { useEffect, useState } from 'react';

import { logger } from '../app/logger';
import { listProviderConnections, type ProviderConnection } from '../app/providerConnectionsApi';

/**
 * Conexiones de proveedor conocidas por el host, para que `modelRefFor`
 * pueda mapear el modelo cloud elegido en el editor a su conexión dueña.
 *
 * A diferencia de `useInstallRoot`, no reintenta: si el host todavía no
 * respondió, el editor sigue mandando `cloud` (el comportamiento de hoy) en
 * vez de reintentar en segundo plano por algo que sólo importa al arrancar
 * una ejecución.
 */
export function useProviderConnections(): ProviderConnection[] {
  const [connections, setConnections] = useState<ProviderConnection[]>([]);

  useEffect(() => {
    let cancelled = false;

    listProviderConnections()
      .then((wire) => {
        if (!cancelled) setConnections(wire.connections);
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
  }, []);

  return connections;
}
