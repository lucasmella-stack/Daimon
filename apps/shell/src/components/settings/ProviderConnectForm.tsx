import { predictApiKeyProvider } from "../../app/providers/apiKeyHints";
import type { ProviderInfo } from "../../app/providers/catalog";
import { StateButton } from "../ui/StateButton";

/** Lo que la persona va escribiendo para conectar un proveedor. */
export interface ConnectionDraft {
  apiKey: string;
  label: string;
  /** Sólo el proveedor personalizado. */
  baseUrl: string;
  defaultModel: string;
}

const FIELD = "rounded-lg bg-field px-3 py-1.5 text-xs text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent";

/** Otra clave para una conexión que ya existe (18/12): la cajita propia no tenía dónde cargarla. */
export function ApiKeyChangeForm({
  name,
  value,
  onChange,
  saving,
  onSave,
}: {
  name: string;
  value: string;
  onChange: (value: string) => void;
  saving: boolean;
  onSave: () => void;
}) {
  return (
    <form
      className="flex gap-2 px-3 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (value.trim() && !saving) onSave();
      }}
    >
      <input
        type="password"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete="off"
        autoFocus
        placeholder={`Clave nueva de ${name}`}
        className={`min-w-0 flex-1 font-mono ${FIELD}`}
      />
      <StateButton
        variant="primary"
        onClick={onSave}
        labels={{ idle: "Guardar", saving: "Guardando..." }}
        state={saving ? "saving" : "idle"}
        disabled={saving || !value.trim()}
      />
    </form>
  );
}

/**
 * Conectar un proveedor: la key y un botón, apilados para entrar en el ancho de la cajita. Los
 * campos conservan su fondo (bg-field), que es la señal de que son campos. El personalizado pide
 * además su dirección y su modelo.
 */
export function ProviderConnectForm({
  info,
  draft,
  onDraft,
  saving,
  disabled,
  onConnect,
  onAccountConnect,
}: {
  info: ProviderInfo;
  draft: ConnectionDraft;
  onDraft: (patch: Partial<ConnectionDraft>) => void;
  saving: boolean;
  /** Otra acción del panel está en curso. */
  disabled: boolean;
  onConnect: () => void;
  /** Conectar iniciando sesión en el proveedor, sin pegar una key. Sólo quien lo ofrece (OpenRouter). */
  onAccountConnect?: () => void;
}) {
  const custom = info.id === "custom";
  const prediction = predictApiKeyProvider(draft.apiKey);
  const incomplete = custom ? !draft.baseUrl.trim() || !draft.defaultModel.trim() : !draft.apiKey.trim();
  return (
    <div className="flex flex-col gap-2 px-3 py-3">
      {onAccountConnect && (
        <>
          <StateButton
            variant="primary"
            labels={{ idle: "Conectar con tu cuenta" }}
            state="idle"
            onClick={onAccountConnect}
            disabled={disabled}
          />
          <p className="text-2xs text-ink-faint">O pegá una API key:</p>
        </>
      )}
      <input
        type="password"
        value={draft.apiKey}
        onChange={(event) => onDraft({ apiKey: event.target.value })}
        autoComplete="off"
        placeholder={custom ? "API key (opcional)" : `API key de ${info.name}`}
        className={`w-full min-w-0 font-mono ${FIELD}`}
      />
      {custom && (
        <div className="flex gap-2">
          <input value={draft.baseUrl} onChange={(event) => onDraft({ baseUrl: event.target.value })} placeholder="https://host/v1" className={`min-w-0 flex-1 ${FIELD}`} />
          <input value={draft.defaultModel} onChange={(event) => onDraft({ defaultModel: event.target.value })} placeholder="modelo" className={`w-28 min-w-0 ${FIELD}`} />
        </div>
      )}
      <div className="flex items-center gap-2">
        <input value={draft.label} onChange={(event) => onDraft({ label: event.target.value })} placeholder="Nombre" title="Nombre de la conexión (opcional)" className={`min-w-0 flex-1 ${FIELD}`} />
        <StateButton
          variant={onAccountConnect ? "secondary" : "primary"}
          labels={{ idle: "Conectar", saving: "Conectando..." }}
          state={saving ? "saving" : "idle"}
          onClick={onConnect}
          disabled={disabled || incomplete}
        />
      </div>
      {prediction.provider && prediction.confidence === "high" && prediction.provider !== info.id && (
        <p className="text-2xs text-ink-faint">{prediction.hint}</p>
      )}
    </div>
  );
}
