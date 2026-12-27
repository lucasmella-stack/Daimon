import { useEffect, useRef, useState } from "react";

import { modelRoute } from "@daimon/core";

import { fetchBotsModel, saveBotsModel, type BotsModel } from "../../app/botsApi";

import { HelpHint } from "../ui/HelpHint";
import { Segmented } from "../ui/Segmented";
import { BotsIcon } from "../icons/BotsIcon";
import { messageOf } from "../../app/errorText";

/**
 * Cerebro → Modelos, una fila más del Equipo (24/11; antes era un grupo aparte): el modelo por
 * defecto de los bots. Es el de Mr. Bot Boss y
 * con el que nace cada bot; después cada uno elige el suyo (modelo concreto y
 * esfuerzo) en su charla del teléfono. Acá se elige sólo la ruta: Nube es la
 * conexión activa con su modelo.
 *
 * El valor vive en el host (lo usan igual el escritorio y el teléfono). Si el host
 * no responde o es uno anterior a los bots, la fila no se dibuja: un interruptor
 * que no cambia nada es peor que ninguno.
 */
/** El modelo de una referencia `connection:<id>/<modelo>`; `local` y `cloud` no nombran uno. */
function concreteModel(ref: string): string | null {
  return ref.startsWith("connection:") && ref.includes("/") ? ref.slice(ref.indexOf("/") + 1) : null;
}

export function BotsModelSetting() {
  const [model, setModel] = useState<BotsModel | null>(null);
  // El modelo concreto, si el teléfono eligió uno (`connection:<id>/<modelo>`): se nombra.
  const [concrete, setConcrete] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Dos cambios seguidos: sólo la respuesta del último decide qué se muestra.
  const requestRef = useRef(0);

  useEffect(() => {
    let alive = true;
    fetchBotsModel()
      .then((result) => {
        if (!alive) return;
        setModel(modelRoute(result.model));
        setConcrete(concreteModel(result.model));
      })
      .catch(() => {
        if (alive) setModel(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  if (model === null) return null;

  const change = (next: BotsModel) => {
    const previous = model;
    const request = ++requestRef.current;
    setModel(next);
    setError(null);
    saveBotsModel(next)
      .then((result) => {
        if (requestRef.current !== request) return;
        setModel(modelRoute(result.model));
        setConcrete(concreteModel(result.model));
      })
      .catch((cause: unknown) => {
        if (requestRef.current !== request) return;
        // No quedó guardado: el control vuelve a decir lo que el host tiene.
        setModel(previous);
        setError(messageOf(cause));
      });
  };

  return (
    <div role="group" aria-label="Bots" className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div className="flex min-w-0 items-center gap-3">
        <BotsIcon size={22} className="shrink-0 text-ink-muted" />
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-sm text-ink">
            Bots
            <HelpHint label="Bots">El modelo de Mr. Bot Boss y con el que nace cada bot nuevo. Local no sale de esta máquina; Nube usa el proveedor activo.</HelpHint>
          </p>
          <p className="truncate text-xs text-ink-muted">
            {error ?? (concrete ? `${concrete}, elegido en el teléfono` : model === "local" ? "Modelo local" : "Proveedor activo")}
          </p>
        </div>
      </div>
      <Segmented<BotsModel>
        value={model}
        options={[
          { value: "local", label: "Local" },
          { value: "cloud", label: "Nube" },
        ]}
        onChange={change}
        variant="radio"
        size="sm"
        aria-label="Modelo de los bots"
      />
    </div>
  );
}
