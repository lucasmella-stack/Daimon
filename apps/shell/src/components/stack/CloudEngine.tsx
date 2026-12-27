import { useState } from "react";

import { LOCAL_TARGET } from "../../app/modelTags";
import { API_PROVIDERS } from "../../app/providers/catalog";
import { audioModels, audioOffer, SENSE_NAME } from "../../app/stack/cloudAudio";
import { parseSlotValue, slotOptions } from "../../app/teamSlots";
import type { SenseEngine } from "../../hooks/useVisionRoute";
import { Select } from "../ui/Select";
import { Button } from "../ui/panel";

/**
 * Lo que va adentro de la cajita "Nube": el modelo del proveedor y, para la voz,
 * el nombre de voz. "Usar" lo guarda en el host y avisa a quien la monta.
 */
export function CloudEngineBody({
  engine,
  sense,
  inUse,
  onUse,
}: {
  engine: SenseEngine;
  sense: "stt" | "tts";
  inUse: boolean;
  /** Tras guardar la elección en el host. */
  onUse: () => void;
}) {
  const { route, connections, models, error } = engine;
  const saved = route && route.target !== LOCAL_TARGET ? `${route.target}/${route.model ?? ""}` : "";
  const [picked, setPicked] = useState<string | null>(null);
  const [voice, setVoice] = useState<string | null>(null);
  const value = picked ?? saved;
  const voiceName = voice ?? route?.voice ?? "";

  if (connections.length === 0) {
    return <p className="px-4 py-2.5 text-xs text-ink-muted">Conectá un proveedor en Modelos para usar un modelo de nube.</p>;
  }

  const options = slotOptions("arquitecto", connections, {}, null)
    .filter((option) => option.value !== LOCAL_TARGET)
    .flatMap((option) => {
      const { target } = parseSlotValue(option.value);
      const connection = connections.find((item) => item.id === target);
      const origin = API_PROVIDERS.find((provider) => provider.id === connection?.provider)?.name ?? connection?.label ?? target;
      // Sólo los modelos que por su nombre sirven para este sentido (o todos, si ninguno lo dice).
      return audioModels(models[target] ?? [], sense).map((model) => ({ value: `${target}/${model}`, label: `${model} · ${origin}` }));
    });
  // Un modelo en uso que el catálogo ya no trae se muestra igual.
  if (saved && !options.some((option) => option.value === saved)) options.push({ value: saved, label: route?.model ?? saved });

  // Ninguna conexión trae modelos de este sentido (y no hay uno ya elegido que mostrar).
  if (options.length === 0 && audioOffer(connections, models, sense) === "none") {
    return (
      <p className="px-4 py-2.5 text-xs text-ink-muted">
        Ninguno de tus proveedores conectados tiene modelos de {SENSE_NAME[sense]}. Los ofrecen OpenAI y Groq, entre otros: conectá uno en Modelos.
      </p>
    );
  }

  const unchanged = value === saved && voiceName === (route?.voice ?? "");
  const apply = async () => {
    const { target, model } = parseSlotValue(value);
    // Sólo si el host lo guardó: avisar antes mandaría el audio o la voz a un motor que no quedó elegido.
    if (await engine.choose(target, model, sense === "tts" ? voiceName.trim() || null : null)) onUse();
  };

  return (
    <>
      {/* Sin rótulo: el selector ya dice qué elegir. Los controles bajan de renglón si no entran. */}
      <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
        {options.length === 0 && <p className="w-full text-2xs text-ink-faint">Esperando el catálogo del proveedor…</p>}
        <div className="min-w-0 flex-1 basis-40">
        <Select
          size="sm"
          aria-label={sense === "tts" ? "Modelo de voz" : "Modelo de transcripción"}
          value={value}
          placeholder="Elegí un modelo"
          options={options}
          onChange={setPicked}
        />
        </div>
        {sense === "tts" && (
          <input
            aria-label="Nombre de la voz"
            value={voiceName}
            onChange={(event) => setVoice(event.target.value)}
            placeholder="voz (alloy)"
            className="min-w-0 flex-1 basis-24 rounded-lg bg-field px-2.5 py-1.5 text-xs text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
          />
        )}
        <Button variant="secondary" disabled={!value || (inUse && unchanged)} onClick={() => void apply()}>
          Usar
        </Button>
      </div>
      {error && route && <p className="px-4 py-2.5 text-xs text-ink-muted">{error}</p>}
    </>
  );
}
