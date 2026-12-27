import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { changedShared, createSettingsClient, pickShared, type SharedSettingKey } from "@daimon/core";

import { hostHeaders } from "../app/http";
import { logger } from "../app/logger";
import type { DaimonSettings } from "../app/settingsTypes";
import { LOCAL_HOST_BASE_URL } from "../voice/endpoints";

export const settingsClient = createSettingsClient({
  baseUrl: LOCAL_HOST_BASE_URL,
  headers: hostHeaders,
  // Se busca `fetch` en cada llamada: los tests lo reemplazan.
  fetch: (url, init) => fetch(url, init),
});

/** Cuánto se espera después de un cambio antes de guardarlo en el host (una ráfaga va junta). */
export const SETTINGS_SAVE_DELAY_MS = 500;

type Shared = Partial<Record<SharedSettingKey, unknown>>;

/**
 * Los Ajustes compartidos con el teléfono viven en el host.
 * Al arrancar (y al volver a la ventana) se leen y se mezclan con los de acá; si el host no tiene
 * nada, se le sube lo de esta ventana una vez (la migración). Cada cambio de una clave compartida se
 * guarda en el host. Sin host, todo sigue andando con la copia de la ventana.
 */
export function useSharedSettingsSync(
  settings: DaimonSettings,
  setSettings: Dispatch<SetStateAction<DaimonSettings>>,
  normalize: (raw: Partial<DaimonSettings>) => DaimonSettings,
  client = settingsClient,
): void {
  /** Lo que el host tiene, según lo último que se leyó o se guardó: con qué se compara un cambio. */
  const synced = useRef<Shared | null>(null);
  const latest = useRef(settings);
  latest.current = settings;

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const document = await client.fetch();
        if (!alive) return;
        if (Object.keys(document.settings).length === 0) {
          // El host todavía no tiene Ajustes: se le suben los de esta ventana, una vez.
          const mine = pickShared(latest.current);
          await client.patch(mine);
          if (alive) synced.current = mine;
          return;
        }
        setSettings((current) => {
          const merged = normalize({ ...current, ...(document.settings as Partial<DaimonSettings>) });
          synced.current = pickShared(merged);
          return merged;
        });
        // Una clave que se sumó a la lista después (el tema, 29/11) no está en el host: va la de esta
        // ventana, o el teléfono no la ve hasta que alguien la cambie.
        const missing = Object.fromEntries(Object.entries(pickShared(latest.current)).filter(([key]) => !(key in document.settings)));
        if (Object.keys(missing).length > 0) {
          const saved = await client.patch(missing);
          if (alive) synced.current = { ...synced.current, ...pickShared(saved.settings) };
        }
      } catch (cause) {
        // Sin host (o uno anterior a los Ajustes compartidos): sigue con la copia de la ventana.
        logger.warn("No se pudieron leer los Ajustes del host:", cause);
      }
    };
    void load();
    // Lo que se cambió en el teléfono se ve al volver a la ventana.
    window.addEventListener("focus", load);
    return () => {
      alive = false;
      window.removeEventListener("focus", load);
    };
  }, [client, normalize, setSettings]);

  useEffect(() => {
    // Hasta saber qué tiene el host no se manda nada: pisaría lo del teléfono con lo de acá.
    if (synced.current === null) return;
    const changes = changedShared(synced.current, pickShared(settings));
    if (Object.keys(changes).length === 0) return;
    const timer = setTimeout(() => {
      client
        .patch(changes)
        .then((document) => {
          synced.current = { ...synced.current, ...pickShared(document.settings) };
        })
        .catch((cause) => logger.warn("No se pudieron guardar los Ajustes en el host:", cause));
    }, SETTINGS_SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [client, settings]);
}
