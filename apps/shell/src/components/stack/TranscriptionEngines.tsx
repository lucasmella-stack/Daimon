import { useState } from "react";
import { IconDeviceMobile } from "@tabler/icons-react";

import { whisperSize } from "@daimon/core";

import { whisperMissing, whisperSummary } from "../../app/whisperSummary";
import { LOCAL_TARGET } from "../../app/modelTags";
import { useSenseRoute } from "../../hooks/useVisionRoute";
import { useWhisperEngine } from "../../hooks/useWhisperEngine";
import { setSttCloud } from "../../voice/sttRoute";
import { ProviderLogo } from "../providers/ProviderLogo";
import { Button } from "../ui/panel";
import { CloudEngineBody } from "./CloudEngine";
import { cloudTile } from "./cloudTile";
import { EngineRow, EngineTiles, InUse, type EngineTile } from "./EngineTiles";
import { phoneSttStatus, usePhoneStt } from "../../hooks/usePhoneStt";
import { PhoneSttBody } from "./PhoneStt";


/**
 * Los motores de transcripción como cajitas: whisper.cpp (local, con sus
 * modelos: el que falta se instala y se activa con un clic) y Nube (un modelo
 * de un proveedor conectado). El audio del micrófono sólo sale de la máquina
 * si la nube es el motor en uso.
 */
export function TranscriptionEngines() {
  const whisper = useWhisperEngine();
  const cloud = useSenseRoute("stt");
  const phone = usePhoneStt();
  const cloudInUse = Boolean(cloud.route && cloud.route.target !== LOCAL_TARGET && cloud.route.available !== false);
  // Arranca cerrado, como los proveedores de Modelos: el punto de la cajita ya dice cuál se usa.
  const [open, setPicked] = useState<string | null>(null);
  const { state } = whisper;

  /** El dictado le manda el audio al motor en uso: se le avisa en el momento. */
  const backToLocal = async () => {
    if (await cloud.choose(LOCAL_TARGET, null)) setSttCloud(false);
  };

  const tile: EngineTile = {
    id: "whisper",
    name: "whisper.cpp",
    logo: <ProviderLogo provider={{ id: "whisper", name: "Whisper", logo: "openai.svg", mono: true }} />,
    status: whisperSummary(state, whisper.failed).replace(/^Whisper · /, ""),
    dot: !state
      ? whisper.failed ? "problema" : "falta"
      : whisperMissing(state)
        ? "falta"
        : !(state.running || state.running_file) ? "problema" : cloudInUse ? "listo" : "en uso",
  };

  return (
    <EngineTiles
      label="Transcripción"
      tiles={[
        tile,
        cloudTile(cloud, cloudInUse, "stt", (provider) => `El audio del micrófono se manda a ${provider}.`),
        // El teléfono tiene su propio oído y su respaldo: se eligen acá y en el teléfono.
        {
          id: "phone",
          name: "Teléfono",
          logo: <IconDeviceMobile size={20} stroke={1.6} className="shrink-0 text-ink-muted" aria-hidden />,
          status: phoneSttStatus(phone.state),
          dot: phone.state ? "en uso" : phone.error ? "problema" : "falta",
        },
      ]}
      selected={open ?? null}
      onSelect={(id) => setPicked(open === id ? null : id)}
    >
      {open === "cloud" && (
        <CloudEngineBody
          engine={cloud}
          sense="stt"
          inUse={cloudInUse}
          onUse={() => setSttCloud(true)}
        />
      )}
      {open === "phone" && <PhoneSttBody phone={phone} cloud={cloud} />}
      {open === "whisper" && cloudInUse && (
        <EngineRow title="El dictado está usando la nube." detail="Volver al oído local deja el audio en esta máquina.">
          <Button variant="secondary" onClick={() => void backToLocal()}>
            Usar el oído local
          </Button>
        </EngineRow>
      )}
      {open !== "whisper" ? null : state ? (
        state.models.map((model) => {
          const downloading = model.download?.state === "downloading";
          return (
            <EngineRow
              key={model.id}
              title={model.label}
              detail={downloading ? `bajando… ${model.download!.percent} %` : model.installed ? "instalado" : whisperSize(model.size_mb)}
            >
              {state.running === model.id && !state.restarting && !cloudInUse ? (
                <InUse />
              ) : state.running === model.id && !state.restarting ? (
                <span className="text-2xs text-ink-faint">andando</span>
              ) : (
                <Button
                  variant="secondary"
                  aria-label={`${model.installed ? "Usar" : "Instalar"} ${model.label}`}
                  disabled={whisper.busy}
                  onClick={() => void whisper.choose(model.id)}
                >
                  {model.installed ? "Usar" : "Instalar"}
                </Button>
              )}
            </EngineRow>
          );
        })
      ) : (
        <p className="px-4 py-2.5 text-xs text-ink-muted">{whisperSummary(state, whisper.failed)}</p>
      )}
      {open === "whisper" && whisper.error && <p className="px-4 py-2.5 text-xs text-ink-muted">No se pudo cambiar: {whisper.error}</p>}
    </EngineTiles>
  );
}
