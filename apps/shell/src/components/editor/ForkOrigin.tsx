import { IconArrowsSplit2, IconX } from "@tabler/icons-react";

import type { ForkSeed } from "../../hooks/useAgentKernel";
import { AgentMarkdown } from "./AgentMarkdown";

/**
 * La sesión bifurcada, antes de su primer pedido: muestra lo que se pidió y lo que Daimon contestó
 * en la otra, y debajo la marca de dónde sigue. Con sólo un renglón sobre el cuadro, tocar
 * «bifurcar» dejaba una sesión vacía y parecía que no había hecho nada. La ×
 * descarta ese contexto y la sesión nace limpia. Después del primer pedido sigue arriba del hilo
 * (`settled`): antes desaparecía y no se veía de dónde venía la sesión.
 */
export function ForkOrigin({ seed, onClear, settled = false }: { seed: ForkSeed; onClear?: () => void; settled?: boolean }) {
  return (
    <div data-fork-origin className="flex w-full max-w-2xl flex-col gap-6">
      <div className="flex flex-col gap-6 opacity-70">
        <div className="flex justify-end">
          <p className="max-w-[82%] whitespace-pre-wrap rounded-xl bg-(--ed-bubble) px-3.5 py-2.5 text-sm leading-6 text-(--ed-read)">
            {seed.objective}
          </p>
        </div>
        <div data-fork-answer className="text-sm leading-6 text-(--ed-text) [&_li]:my-1 [&_p]:my-2.5">
          <AgentMarkdown text={seed.answer} />
        </div>
      </div>
      <p className="flex items-center gap-2 border-t border-(--ed-border) pt-2 text-xs text-(--ed-muted)">
        <IconArrowsSplit2 size={13} className="shrink-0" aria-hidden />
        <span className="min-w-0 flex-1">
          {/* Con la sesión ya en marcha queda como marca de dónde vino. */}
          {settled ? "Esta sesión sigue desde acá." : "Sesión nueva: lo que escribas sigue desde acá."}
        </span>
        {onClear && (
          <button
            type="button"
            onClick={onClear}
            title="Empezar sin ese contexto"
            aria-label="Empezar sin ese contexto"
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded hover:text-(--ed-text)"
          >
            <IconX size={12} />
          </button>
        )}
      </p>
    </div>
  );
}
