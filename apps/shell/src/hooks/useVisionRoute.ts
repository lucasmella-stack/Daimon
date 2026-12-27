import { useCallback, useEffect, useRef, useState } from "react";

import { logger } from "../app/logger";
import { discoverProviderModels, listProviderConnections, type ProviderConnection } from "../app/providerConnectionsApi";
import { getSense, setSense, type Sense, type SenseRoute } from "../app/sensesApi";
import { messageOf } from "../app/errorText";

export interface SenseEngine {
  /** `null` hasta que el host contesta. */
  route: SenseRoute | null;
  /** Las conexiones que pueden servir: las que tienen credencial. */
  connections: ProviderConnection[];
  /** El catálogo que trajo la API de cada conexión. */
  models: Record<string, string[]>;
  error: string | null;
  /** `local`, o una conexión y su modelo (y, para la voz, el nombre de voz). Devuelve si el host lo aceptó: quien llama no puede dar por hecho el cambio. */
  choose: (target: string, model: string | null, voice?: string | null) => Promise<boolean>;
}

export type VisionEngine = SenseEngine;

/** Con qué ve Daimon una imagen: ver `useSenseRoute`. */
export function useVisionRoute(): VisionEngine {
  return useSenseRoute("vision");
}

/**
 * A dónde va un sentido (vista, oído o voz) según el host, y las conexiones de
 * nube que podrían servirlo. El catálogo de cada conexión se pide una vez.
 */
export function useSenseRoute(sense: Sense): SenseEngine {
  const [route, setRoute] = useState<SenseRoute | null>(null);
  const [connections, setConnections] = useState<ProviderConnection[]>([]);
  const [models, setModels] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const asked = useRef(new Set<string>());

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [chosen, listed] = await Promise.all([getSense(sense), listProviderConnections()]);
        if (!alive) return;
        setRoute(chosen);
        setConnections(listed.connections.filter((connection) => connection.api_key_configured));
      } catch (cause) {
        logger.warn(`No se pudo leer el sentido ${sense}:`, cause);
        if (alive) setError(sense === "vision" ? "el host no informa con qué ve" : "el host no informa el motor");
      }
    })();
    return () => {
      alive = false;
    };
  }, [sense]);

  // El catálogo de cada conexión, una vez: si falla, queda su modelo por defecto.
  useEffect(() => {
    for (const connection of connections) {
      if (asked.current.has(connection.id)) continue;
      asked.current.add(connection.id);
      void (async () => {
        try {
          const found = await discoverProviderModels(connection.id);
          setModels((current) => ({ ...current, [connection.id]: found.models }));
        } catch (cause) {
          logger.warn(`No se pudo traer el catálogo de ${connection.label}:`, cause);
        }
      })();
    }
  }, [connections]);

  const choose = useCallback(
    async (target: string, model: string | null, voice?: string | null) => {
      try {
        setRoute(await setSense(sense, target, model, voice));
        setError(null);
        return true;
      } catch (cause) {
        setError(messageOf(cause, "no se pudo cambiar el motor"));
        return false;
      }
    },
    [sense],
  );

  return { route, connections, models, error, choose };
}
