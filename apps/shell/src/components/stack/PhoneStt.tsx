import { parseSlotValue, PHONE_STT_FALLBACKS, phoneSttValue, sttOptions } from "@daimon/core";

import type { PhoneStt } from "../../hooks/usePhoneStt";
import type { SenseEngine } from "../../hooks/useVisionRoute";
import { Select } from "../ui/Select";
import { EngineRow } from "./EngineTiles";

/** Adentro de la cajita «Teléfono»: el oído del teléfono y qué hace si la PC no contesta. */
export function PhoneSttBody({ phone, cloud }: { phone: PhoneStt; cloud: SenseEngine }) {
  const { state } = phone;
  const saved = state ? phoneSttValue(state) : "";
  const options = sttOptions(cloud.connections, cloud.models, "phone", { value: saved, label: state?.route.model ?? null });

  const pick = (value: string) => {
    if (value === saved) return;
    const { target, model } = parseSlotValue(value);
    void phone.choose(target, model);
  };

  return (
    <>
      <EngineRow title="Oído del teléfono" detail="Con qué se transcribe lo que dictás en el teléfono.">
        <div className="w-56">
          <Select size="sm" aria-label="Oído del teléfono" value={saved} options={options} onChange={pick} />
        </div>
      </EngineRow>
      <EngineRow title="Si la PC no está" detail="Android dicta sin la PC, pero el audio pasa por Google.">
        <div className="w-56">
          <Select
            size="sm"
            aria-label="Si la PC no está"
            value={state?.fallback ?? "none"}
            options={[...PHONE_STT_FALLBACKS]}
            onChange={(value) => void phone.setFallback(value)}
          />
        </div>
      </EngineRow>
      {phone.error && <p className="px-4 py-2.5 text-xs text-ink-muted">No se pudo cambiar: {phone.error}</p>}
    </>
  );
}
