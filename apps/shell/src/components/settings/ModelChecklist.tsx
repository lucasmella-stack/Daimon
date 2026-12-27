import { IconCheck, IconStarFilled } from "@tabler/icons-react";
import { useMemo, useState } from "react";

import { modelName } from "../../app/providers/modelNames";
import { recommendationsFor, starLabel } from "../../app/providers/recommendedModels";
import { SearchField } from "../ui/SearchField";

/**
 * Todos los modelos que trae la API de una conexión, cada uno se tilda tocando su nombre: en los
 * selectores aparecen los tildados y el que está en uso. Con cientos (AI/ML trae 776) se busca.
 */
export function ModelChecklist({
  provider,
  providerId,
  models,
  chosen,
  disabled,
  onChange,
}: {
  provider: string;
  /** El id del proveedor (`deepseek`): con él se marcan con estrella los recomendados medidos. */
  providerId?: string;
  models: string[];
  chosen: string[];
  disabled?: boolean;
  onChange: (next: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const picked = useMemo(() => new Set(chosen), [chosen]);
  const wanted = query.trim().toLowerCase();
  const found = wanted
    ? models.filter((m) => m.toLowerCase().includes(wanted) || (modelName(m) ?? "").toLowerCase().includes(wanted))
    : models;
  // Los recomendados primero: con cientos de modelos (AI/ML trae 776) no se encontraban.
  const starred = found.filter((m) => recommendationsFor(providerId, m).length > 0);
  const shown = [...starred, ...found.filter((m) => !starred.includes(m))];

  const toggle = (model: string) => {
    // En el orden de la API, para que la lista guardada no dependa del orden de los clics.
    const next = new Set(picked);
    if (next.has(model)) next.delete(model);
    else next.add(model);
    onChange(models.filter((m) => next.has(m)));
  };

  return (
    <div role="group" aria-label={`Modelos de ${provider}`} className="flex flex-col gap-2 px-3 py-2">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <SearchField size="sm" value={query} onChange={setQuery} placeholder="Buscar modelo" aria-label="Buscar modelo" />
        </div>
        <span className="shrink-0 text-2xs text-ink-faint">
          {picked.size} de {models.length}
        </span>
      </div>
      <ul className="max-h-64 overflow-y-auto">
        {shown.map((model) => {
          const name = modelName(model);
          const on = picked.has(model);
          const recommended = recommendationsFor(providerId, model);
          return (
            <li key={model}>
              {/* Sin casilla (16/12): se toca el nombre y el tilde aparece al lado. */}
              <button
                type="button"
                title={model}
                aria-pressed={on}
                disabled={disabled}
                onClick={() => toggle(model)}
                className={`flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs hover:bg-field disabled:opacity-50 ${
                  on ? "text-ink" : "text-ink-muted"
                }`}
              >
                {/* Una sola línea: en la cajita no entran nombre e id juntos; el id va al pasar el mouse. */}
                <span className="min-w-0 flex-1 truncate">{name ?? model}</span>
                {recommended.length > 0 && (
                  <span role="img" aria-label={starLabel(recommended)} title={starLabel(recommended)} className="shrink-0">
                    <IconStarFilled size={13} className="text-amber-400" aria-hidden />
                  </span>
                )}
                {on && <IconCheck data-tilde size={14} className="shrink-0 text-emerald-500" aria-hidden />}
              </button>
            </li>
          );
        })}
      </ul>
      {shown.length === 0 && <p className="text-xs text-ink-faint">Ningún modelo coincide con “{query}”.</p>}
    </div>
  );
}
