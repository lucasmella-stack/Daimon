import { IconCloud } from "@tabler/icons-react";

import { LOCAL_TARGET } from "../../app/modelTags";
import { API_PROVIDERS } from "../../app/providers/catalog";
import { audioOffer, SENSE_NAME } from "../../app/stack/cloudAudio";
import type { SenseEngine } from "../../hooks/useVisionRoute";
import { ProviderLogo } from "../providers/ProviderLogo";
import type { EngineTile } from "./EngineTiles";

/** El proveedor de la conexión elegida para un sentido, si sigue existiendo. */
export function chosenProvider(engine: SenseEngine) {
  const { route, connections } = engine;
  const connection = route && route.target !== LOCAL_TARGET ? connections.find((item) => item.id === route.target) : undefined;
  const info = connection ? API_PROVIDERS.find((provider) => provider.id === connection.provider) : undefined;
  return { connection, info, name: info?.name ?? connection?.label ?? "un proveedor de nube" };
}

/**
 * La cajita "Nube" de un sentido de audio (voz o transcripción): el motor es un
 * modelo de un proveedor conectado en Modelos. `inUse` lo decide quien la monta,
 * porque "en uso" no es lo mismo para el oído (lo dice el host) que para la voz
 * (lo dice el perfil activo).
 */
export function cloudTile(
  engine: SenseEngine,
  inUse: boolean,
  sense: "stt" | "tts",
  /** A quién se manda qué, mientras esté en uso: va detrás del «!» de la cajita. */
  notice?: (provider: string) => string,
): EngineTile {
  const { route, connections, models, error } = engine;
  // Un proveedor de chat conectado no por eso hace audio: sin modelos de este sentido no está "disponible".
  const none = connections.length > 0 && audioOffer(connections, models, sense) === "none";
  const { info, name } = chosenProvider(engine);
  const gone = Boolean(route && route.target !== LOCAL_TARGET && route.available === false);
  return {
    id: "cloud",
    name: "Nube",
    logo: info ? <ProviderLogo provider={info} /> : <IconCloud size={24} stroke={1.5} className="shrink-0 text-ink-muted" aria-hidden />,
    status: !route
      ? (error ?? "comprobando")
      : gone
        ? "la conexión elegida ya no está"
        : inUse
          ? `en uso · ${name}`
          : none
            ? `ningún proveedor con ${SENSE_NAME[sense]}`
            : connections.length > 0
              ? "disponible"
              : "sin proveedor conectado",
    dot: !route ? (error ? "problema" : "falta") : gone ? "problema" : inUse ? "en uso" : connections.length > 0 && !none ? "listo" : "falta",
    hint: inUse && notice ? notice(name) : undefined,
  };
}
