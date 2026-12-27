import { IconAlertTriangle } from "@tabler/icons-react";

import type { HostState } from "../../hooks/useHost";
import { useKernelModules } from "../../hooks/useKernelModules";
import { Spinner } from "../ui/Spinner";
import { EngineCard } from "./EngineCard";
import { KernelPreview } from "./KernelPreview";

export interface KernelPanelProps {
  /** El host, para los modelos del equipo local (`/health`). */
  host: HostState;
}

/**
 * Pantalla Kernel: un tablero de tres paneles (siempre, cuando hace falta, estado) con lo
 * que el kernel sabe, sus módulos y los datos del motor. Los modelos y las conexiones de
 * nube viven en Modelos.
 * Los módulos viven enteros en Módulos (`ModulesSection`).
 */
export function KernelPanel(props: KernelPanelProps) {
  const { state, loading, error } = useKernelModules();

  return (
    // Sin `Page`: el tablero ocupa todo el alto de la vista, sin lugar de sobra abajo.
    <div data-kernel-panel className="flex h-full min-h-0 flex-col p-2 text-ink-soft">
      {error && !state && (
        <div
          role="alert"
          className="flex items-start gap-2 px-4 text-xs text-red-400"
        >
          <IconAlertTriangle className="mt-0.5 shrink-0" size={14} />
          <span>No se pudo cargar el estado del kernel: {error}</span>
        </div>
      )}

      {!state && loading && (
        <div className="flex flex-col items-center justify-center gap-2 py-8 text-ink-faint">
          <span className="text-brand">
            <Spinner size={20} />
          </span>
          <span className="text-sm">Cargando el cerebro...</span>
        </div>
      )}

      {state && (
        <KernelPreview
          content={state.content}
          modules={state.modules}
          tokens={state.kernel?.corpusTokens ?? null}
          online={state.engine.online}
          engine={<EngineCard state={state} hostHealth={props.host.health} />}
        />
      )}
    </div>
  );
}
