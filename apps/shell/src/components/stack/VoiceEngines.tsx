import { useEffect, useState } from "react";
import { IconPlayerPlay, IconVolume } from "@tabler/icons-react";

import { clearCloudVoiceCache } from "../../app/stack/cloudAudio";
import { logger } from "../../app/logger";
import { COQUI_LOGO } from "../../app/speechModels";
import type { HealthState } from "../../hooks/useHealth";
import { useSenseRoute } from "../../hooks/useVisionRoute";
import type { VoiceProfile } from "../../voice/index.js";
import { CLOUD_VOICE_PROFILE_ID, voiceEngineOf, type VoiceEngineId } from "../../voice/index.js";
import { listInstalledVoices } from "../../voice/voicePackStorage";
import { ProviderLogo } from "../providers/ProviderLogo";
import { Button } from "../ui/panel";
import { CloudEngineBody } from "./CloudEngine";
import { cloudTile } from "./cloudTile";
import { EngineRow, EngineTiles, InUse, type EngineTile } from "./EngineTiles";

export interface StackVoice {
  profiles: VoiceProfile[];
  activeProfile: VoiceProfile;
  setProfile: (id: string) => void;
  speak: (text: string) => Promise<void> | void;
}

const ENGINES: { id: Exclude<VoiceEngineId, "cloud">; name: string; note: string }[] = [
  { id: "piper", name: "Piper", note: "Local, en tiempo real en CPU." },
  { id: "xtts", name: "XTTS", note: "Local, voz clonada. Lenta en CPU: no habla en tiempo real." },
];

/**
 * Los motores de voz como cajitas. Cada motor lista sus voces: "Usar" la deja
 * elegida (el servidor de voz baja la de Piper que falte la primera vez) y
 * "Escuchar" hace hablar a la que está en uso.
 */
export function VoiceEngines({ voice, health }: { voice: StackVoice; health: HealthState }) {
  const active = voiceEngineOf(voice.activeProfile);
  const cloud = useSenseRoute("tts");
  const cloudInUse = active === "cloud";

  /** Con el modelo y la voz guardados en el host, el perfil de nube pasa a ser el que habla. */
  const switchToCloud = () => {
    const profile = voice.profiles.find((item) => item.id === CLOUD_VOICE_PROFILE_ID);
    // La caché es por perfil y el de nube es uno solo: lo dicho con la voz anterior no sirve.
    if (profile) void clearCloudVoiceCache(profile.voiceRef).catch((cause) => logger.warn("No se pudo limpiar la caché de la voz de nube:", cause));
    voice.setProfile(CLOUD_VOICE_PROFILE_ID);
  };
  // Arranca todo cerrado, como los proveedores de Modelos: abierto, el motor cuelga encima de lo
  // que hay debajo, y cuál está en uso ya lo dice el punto de su cajita.
  const [open, setPicked] = useState<string | null>(null);
  const down = health.voice === "down";

  // Una instalación nueva no trae XTTS ni las grabaciones que clona: ofrecerlo sería dejar a Daimon mudo.
  // Mientras el servidor no contesta no se esconde nada.
  const [installed, setInstalled] = useState<string[] | null>(null);
  useEffect(() => {
    if (down) return;
    let alive = true;
    listInstalledVoices()
      .then((ids) => alive && setInstalled(ids))
      .catch((cause) => logger.warn("No se pudo leer qué voces hay instaladas:", cause));
    return () => {
      alive = false;
    };
    // Con el estado entero y no sólo `down`: al arrancar, el primer pedido suele llegar antes que el servidor.
  }, [health.voice, down]);
  const offered = voice.profiles.filter(
    (profile) =>
      voiceEngineOf(profile) !== "xtts" ||
      installed === null ||
      profile.id === voice.activeProfile.id ||
      installed.includes(profile.voiceRef ?? profile.id),
  );

  const tiles: EngineTile[] = ENGINES.filter((engine) => offered.some((profile) => voiceEngineOf(profile) === engine.id)).map((engine) => ({
    id: engine.id,
    name: engine.name,
    logo:
      engine.id === "xtts" ? (
        <ProviderLogo provider={COQUI_LOGO} />
      ) : (
        <IconVolume size={24} stroke={1.5} className="shrink-0 text-ink-muted" aria-hidden />
      ),
    status: down ? "servicio de voz caído" : active === engine.id ? `en uso · ${voice.activeProfile.label}` : "instalado",
    dot: down ? "problema" : active === engine.id ? "en uso" : "listo",
    hint: engine.note,
  }));
  tiles.push(cloudTile(cloud, cloudInUse, "tts", (provider) => `Lo que dice Daimon se manda a ${provider} para convertirlo en voz.`));
  const engine = ENGINES.find((item) => item.id === open);
  const voices = offered.filter((profile) => voiceEngineOf(profile) === open);

  return (
    <EngineTiles label="Voz" tiles={tiles} selected={open} onSelect={(id) => setPicked(open === id ? null : id)}>
      {open === "cloud" && (
        <>
          <CloudEngineBody
            engine={cloud}
            sense="tts"
            inUse={cloudInUse}
            onUse={switchToCloud}
          />
          {cloudInUse && (
            <EngineRow title="Probar la voz">
              <Button variant="secondary" onClick={() => void voice.speak("Hola, soy tu daimon. Esta es mi voz.")}>
                <IconPlayerPlay size={14} stroke={1.75} />
                Escuchar
              </Button>
            </EngineRow>
          )}
        </>
      )}
      {engine && (
        <>
          {voices.map((profile) => {
            const current = profile.id === voice.activeProfile.id;
            return (
              <EngineRow key={profile.id} title={profile.label}>
                {current ? (
                  <>
                    <Button variant="secondary" onClick={() => void voice.speak("Hola, soy tu daimon. Esta es mi voz.")}>
                      <IconPlayerPlay size={14} stroke={1.75} />
                      Escuchar
                    </Button>
                    <InUse />
                  </>
                ) : (
                  <Button variant="secondary" aria-label={`Usar ${profile.label}`} onClick={() => voice.setProfile(profile.id)}>
                    Usar
                  </Button>
                )}
              </EngineRow>
            );
          })}
        </>
      )}
    </EngineTiles>
  );
}
