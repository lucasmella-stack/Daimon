import { useRef, useState } from "react";
import { IconChevronDown, IconCloud } from "@tabler/icons-react";
import { FREE_GROUP, freeFirst, modelOption, modelRoute, type BotModelCatalog, type BotModelOption } from "@daimon/core";

import { DEFAULT_VARIANT } from "../../app/effort";
import { providerById } from "../../app/modelBrands";
import { localModelName } from "../../app/models";
import { EffortPicker } from "../composer/EffortSelect";
import { ModelBrandIcon } from "../icons/ModelBrandIcon";
import { ModelMenuPanel, type ModelMenuEntry } from "../composer/ModelMenuPanel";
import { ProviderLogo } from "../providers/ProviderLogo";
import { Popover } from "../ui/Popover";

/** El modelo y el esfuerzo con que piensa un bot (o Mr. Bot Boss). */
export interface ModelChoice {
  model: string;
  effort: string;
}

/** Cómo se lee un modelo en el selector: el local por su nombre (Daimon-O), no por el alias del host. */
function shownName(option: BotModelOption): string {
  return modelRoute(option.ref) === "local" ? localModelName(option.model) : (option.name ?? option.model);
}

/** El logo de un modelo de bot: el monitor para Daimon-O, el del proveedor para la nube. */
function OptionLogo({ option, size }: { option: BotModelOption; size: number }) {
  if (modelRoute(option.ref) === "local") return <ModelBrandIcon brand="daimon" size={size} />;
  const provider = option.provider ? providerById(option.provider) : undefined;
  return provider ? <ProviderLogo provider={provider} size={size} /> : <IconCloud size={size} className="shrink-0" />;
}

/**
 * El selector de modelo de un bot en el escritorio: el modelo con su logo y su flechita, y al lado
 * el esfuerzo («Alto»), que se toca para elegirlo. El desplegable es el de todo Daimon
 * (`ModelMenuPanel`), con el mismo dibujo que el del teléfono (`apps/mobile/src/components/ModelPicker.tsx`).
 */
export function BotModelPicker({
  value,
  catalog,
  onChange,
  onOpen,
  label = "Modelo",
}: {
  /** `null` mientras no se sabe (el host no contestó): no se puede tocar. */
  value: ModelChoice | null;
  catalog: BotModelCatalog | null;
  onChange: (next: ModelChoice) => void;
  /** Al abrir: se releen los modelos (pudo sumarse una conexión). */
  onOpen?: () => void;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const selected = value ? modelOption(value.model, catalog) : null;
  const variants = selected?.variants ?? [];
  const disabled = value === null || catalog === null;
  const name =
    (selected ? shownName(selected) : null) ??
    (value?.model.startsWith("connection:") ? value.model.slice(value.model.indexOf("/") + 1) : null) ??
    (value ? (modelRoute(value.model) === "local" ? "Local" : "Nube") : "");

  const pick = (option: BotModelOption) => {
    if (!value) return;
    // Un esfuerzo que el modelo nuevo no tiene vuelve a Default.
    const kept = option.variants.includes(value.effort) ? value.effort : "";
    onChange({ model: option.ref, effort: kept });
  };

  const entry = (option: BotModelOption): ModelMenuEntry => ({
    id: option.ref,
    label: shownName(option),
    icon: <OptionLogo option={option} size={15} />,
    group: option.free ? FREE_GROUP : option.provider ? (providerById(option.provider)?.name ?? option.provider) : undefined,
    checked: selected?.ref === option.ref,
    onSelect: () => pick(option),
  });

  return (
    <div className="relative flex min-w-0 items-center">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          if (disabled) return;
          if (!open) onOpen?.();
          setOpen(!open);
        }}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${label}: ${name}`}
        className="flex max-w-80 items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-ink-muted transition hover:bg-field hover:text-ink disabled:opacity-40"
      >
        {selected && <OptionLogo option={selected} size={14} />}
        <span className="truncate">{name}</span>
        <IconChevronDown size={12} className="shrink-0" />
      </button>
      {value && (
        <EffortPicker
          variants={variants}
          value={value.effort || DEFAULT_VARIANT}
          onChange={(stop) => onChange({ model: value.model, effort: stop === DEFAULT_VARIANT ? "" : stop })}
        />
      )}

      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={triggerRef}
        placement="bottom-end"
        role="dialog"
        aria-label={label}
        borderless
      >
        {catalog && value && (
          <ModelMenuPanel
            initialRoute={modelRoute(value.model)}
            local={[entry(catalog.local)]}
            cloud={freeFirst(catalog.cloud, (option) => Boolean(option.free)).map(entry)}
            emptyCloud="Todavía no hay modelos en la nube. Se agregan en el Cerebro."
            onClose={() => setOpen(false)}
          />
        )}
      </Popover>
    </div>
  );
}
