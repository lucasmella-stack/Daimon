
import { engineFacts, type KernelState } from "@daimon/core";

import type { HostHealth } from "../../hooks/useHost";
import { ResidencyIndicator } from "./ResidencyIndicator";

/**
 * Los datos del motor: qué backend sirve el kernel, con qué modelos y si de verdad tiene algo
 * cargado. Van en renglones (dato a la izquierda, valor a la derecha) dentro del panel
 * «Estado» del tablero; hasta el 23/11 eran una rejilla propia arriba de todo.
 *
 * El GPU no va: está siempre a la vista en la barra, con su memoria y su temperatura. «Listo»
 * no se dice; que el equipo no esté listo, sí.
 */
export function EngineCard({ state, hostHealth = null }: { state: KernelState; hostHealth?: HostHealth | null }) {
  const { engine } = state;
  // Sin host no se dice nada del modelo; con host y sin equipo local, se dice.
  const cells = engineFacts(state, hostHealth ? (hostHealth.local_team ?? null) : undefined);
  const native = engine.kind === "llama-native";

  return (
    <dl data-testid="engine-facts" className="flex min-h-0 flex-1 flex-col divide-y divide-edge/60 border-t border-edge/60 text-sm">
      {native && (
        <div className="flex min-h-9 flex-1 items-center justify-between gap-3 px-4 py-2">
          <dt className="text-xs text-ink-muted">Residencia</dt>
          <dd>
            <ResidencyIndicator residency={engine.residency} />
          </dd>
        </div>
      )}
      {cells.map((cell) => (
        <div key={cell.title} data-testid="engine-fact" className="flex min-h-9 flex-1 items-center justify-between gap-3 px-4 py-2">
          <dt className="shrink-0 text-xs text-ink-muted">{cell.title}</dt>
          <dd className="min-w-0 truncate text-right text-ink" title={cell.value}>
            {cell.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
