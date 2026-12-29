import { useState } from "react";
import { IconCloud } from "@tabler/icons-react";

import { LOCAL_TARGET } from "../../app/modelTags";
import { localModelName } from "../../app/models";
import { API_PROVIDERS } from "../../app/providers/catalog";
import { visionCloudOptions } from "../../app/stack/visionOffer";
import { parseSlotValue } from "../../app/teamSlots";
import { useVisionRoute } from "../../hooks/useVisionRoute";
import { ProviderLogo } from "../providers/ProviderLogo";
import { Select } from "../ui/Select";
import { Button } from "../ui/panel";
import { EngineRow, EngineTiles, InUse, type EngineTile } from "./EngineTiles";

/**
 * Con qué ve Daimon una imagen (adjunta, captura de pantalla o cámara): el
 * modelo local, o un modelo de un proveedor conectado en Modelos. Nace en
 * local; con nube elegida, la cajita dice a quién se mandan las imágenes.
 * `localModel` es el que está encendido, no el elegido: `null` si no hay ninguno.
 */
export function VisionEngines({ localModel: servedAlias }: { localModel: string | null }) {
  const localModel = servedAlias ? localModelName(servedAlias) : null;
  const vision = useVisionRoute();
  const { route, connections } = vision;
  const cloud = Boolean(route && route.target !== LOCAL_TARGET);
  // Arranca cerrado, como los proveedores de Modelos: el punto de la cajita ya dice cuál se usa.
  const [open, setPicked] = useState<string | null>(null);

  const connection = cloud ? connections.find((item) => item.id === route!.target) : undefined;
  const info = connection ? API_PROVIDERS.find((provider) => provider.id === connection.provider) : undefined;
  const providerName = info?.name ?? connection?.label ?? "un proveedor de nube";

  // La elección sigue guardada pero su conexión ya no sirve: el host ve en local.
  const gone = cloud && route!.available === false;
  const unknown = vision.error ?? "comprobando";
  const tiles: EngineTile[] = [
    {
      id: "local",
      name: "Local",
      logo: <img src="/icons/daimon-icon-192.png" alt="" width={24} height={24} className="shrink-0 rounded" />,
      status: !route ? unknown : !localModel ? "sin modelo encendido" : cloud ? localModel : `en uso · ${localModel}`,
      dot: !route ? (vision.error ? "problema" : "falta") : !localModel ? "falta" : cloud ? "listo" : "en uso",
      hint: "Las imágenes no salen de esta máquina.",
    },
    {
      id: "cloud",
      name: "Nube",
      logo: info ? <ProviderLogo provider={info} /> : <IconCloud size={24} stroke={1.5} className="shrink-0 text-ink-muted" aria-hidden />,
      status: !route
        ? unknown
        : gone
          ? "la conexión elegida ya no está"
          : cloud
            ? `en uso · ${providerName}`
            : connections.length > 0
              ? "disponible"
              : "sin proveedor conectado",
      dot: !route ? (vision.error ? "problema" : "falta") : gone ? "problema" : cloud ? "en uso" : connections.length > 0 ? "listo" : "falta",
      // A quién van las imágenes y cuáles: detrás del «!», no ocupando la cajita.
      hint:
        connections.length === 0
          ? undefined
          : `${cloud && !gone ? `Las imágenes se mandan a ${providerName}. ` : ""}Adjuntas, pantalla y cámara. El modelo tiene que aceptar imágenes.`,
    },
  ];

  const options = visionCloudOptions(connections, vision.models);
  const value = cloud ? `${route!.target}/${route!.model ?? ""}` : "";
  // Un modelo elegido que el catálogo no trae se muestra igual: es lo que está en uso.
  if (cloud && !options.some((option) => option.value === value)) {
    options.push({ value, label: route!.model ?? value, provider: connection?.provider ?? "" });
  }

  return (
    <EngineTiles label="Visión" tiles={tiles} selected={open} onSelect={(id) => setPicked(open === id ? null : id)}>
      {open === "local" && (
        <EngineRow title={localModel ?? "Sin modelo local"}>
          {route && !cloud ? (
            localModel && <InUse />
          ) : (
            <Button variant="secondary" disabled={!route} onClick={() => void vision.choose(LOCAL_TARGET, null)}>
              Usar
            </Button>
          )}
        </EngineRow>
      )}
      {open === "cloud" &&
        (connections.length === 0 ? (
          <p className="px-4 py-2.5 text-xs text-ink-muted">Conectá un proveedor en Modelos para ver con un modelo de nube.</p>
        ) : (
          <div className="space-y-2 px-4 py-2.5">
            {gone && <p className="text-xs text-ink-muted">La conexión elegida ya no está: las imágenes se quedan en esta máquina.</p>}
            <Select
              size="sm"
              aria-label="Modelo de visión"
              value={value}
              placeholder="Elegí un modelo"
              options={options.map((option) => ({ value: option.value, label: option.label }))}
              onChange={(next) => {
                const { target, model } = parseSlotValue(next);
                void vision.choose(target, model);
              }}
            />
          </div>
        ))}
      {vision.error && route && <p className="px-4 py-2.5 text-xs text-ink-muted">{vision.error}</p>}
    </EngineTiles>
  );
}
