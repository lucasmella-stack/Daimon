import { useEffect, useState } from "react";
import { IconBulb } from "@tabler/icons-react";

import { logger } from "../../app/logger";
import { LOCAL_TARGET } from "../../app/modelTags";
import { getObserver, setObserver, type ObserverConfig } from "../../app/observerApi";
import type { ProviderConnection } from "../../app/providerConnectionsApi";
import { API_PROVIDERS } from "../../app/providers/catalog";
import { parseSlotValue, slotOptions } from "../../app/teamSlots";
import { setObserverEnabled } from "../../hooks/useObserver";
import { HelpHint } from "../ui/HelpHint";
import { Select } from "../ui/Select";
import { messageOf } from "../../app/errorText";

/**
 * El puesto «Proactivo» del Equipo (hasta el 24/11 se llamaba Observador; por dentro lo sigue
 * siendo): con qué modelo piensa las ideas, el local o
 * uno de nube. Con nube, lo que hay en pantalla se manda a ese proveedor, y la
 * fila lo dice mientras esté elegido. Si mira por su cuenta y cada cuánto se
 * decide en Ajustes, con lo demás que Daimon hace solo (`IdeasSection`, 22/11).
 */
export function ObserverSlot({
  connections,
  modelsByConnection,
}: {
  connections: ProviderConnection[];
  modelsByConnection: Record<string, string[]>;
}) {
  const [config, setConfig] = useState<ObserverConfig | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    getObserver()
      .then((loaded) => {
        if (!alive) return;
        setConfig(loaded);
        setObserverEnabled(loaded.enabled);
      })
      .catch((cause) => {
        logger.warn("No se pudo leer el Observador:", cause);
      });
    return () => {
      alive = false;
    };
  }, []);

  // Un host que no conoce al Observador no lo ofrece.
  if (!config) return null;

  const save = async (target: string, model: string | null) => {
    try {
      // Prendido o apagado se cambia en Ajustes, que puede estar abierto encima: se guarda sobre lo último.
      const current = await getObserver();
      const saved = await setObserver(current.enabled, target, model);
      setConfig(saved);
      setObserverEnabled(saved.enabled);
      setError(null);
    } catch (cause) {
      setError(messageOf(cause, "no se pudo guardar"));
    }
  };

  const usable = connections.filter((connection) => connection.api_key_configured);
  const options = slotOptions("arquitecto", usable, modelsByConnection, null).map((option) => ({ value: option.value, label: option.label }));
  const cloud = config.target !== LOCAL_TARGET;
  const value = cloud ? `${config.target}/${config.model ?? ""}` : LOCAL_TARGET;
  if (!options.some((option) => option.value === value)) options.push({ value, label: config.model ?? value });
  const owner = cloud ? connections.find((connection) => connection.id === config.target) : undefined;
  const provider = API_PROVIDERS.find((item) => item.id === owner?.provider)?.name ?? owner?.label ?? "un proveedor de nube";

  const detail = error
    ? `No se pudo guardar: ${error}`
    : cloud && config.available === false
      ? "La conexión elegida ya no está: piensa el modelo local."
      : cloud
        ? `El texto de lo que tenés abierto en la app se manda a ${provider}. Lo que le señalás a Daimon no: eso lo ve el modelo elegido para ver.`
        : null;

  return (
    <div role="group" aria-label="Proactivo" className="px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <IconBulb size={22} stroke={1.5} className="shrink-0 text-ink-muted" aria-hidden />
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-sm text-ink">
              Proactivo
              <HelpHint label="Proactivo">El modelo que piensa las ideas que Daimon te ofrece (Alt+I, o por su cuenta). Si las ofrece solo y cada cuánto se elige en Ajustes → Proactividad.</HelpHint>
            </p>
            <p className="text-xs text-ink-muted">{detail ?? "Modelo local"}</p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-3">
          <Select
            size="sm"
            aria-label="Modelo del Proactivo"
            value={value}
            options={options}
            onChange={(next) => {
              const { target, model } = parseSlotValue(next);
              void save(target, model);
            }}
          />
        </div>
      </div>
    </div>
  );
}
