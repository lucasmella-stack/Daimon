import { RESIDENCY_LABEL } from "@daimon/core";

import type { KernelResidency, KernelResidencyState } from "../../app/kernel/types";

/**
 * Cuatro tonos para cinco estados, y la repetición es a propósito: `stale` y
 * `absent` son los dos casos donde falta hacer algo, y comparten ámbar.
 *
 * `ready` es azul, no verde ni rojo: los estados sirven pero todavía no se
 * usó ninguno. Pintarlo de rojo diría "algo está roto" sobre un host recién
 * arrancado, que es el estado normal después de un reboot.
 *
 * El color va en el punto, nunca en el texto: ámbar o verde sobre fondo claro
 * se lavan y no se leen. El badge queda neutro (`bg-field text-ink-muted`) y el
 * punto conserva la distinción entre niveles.
 */
const DOT: Record<KernelResidencyState, string> = {
  working: "bg-emerald-500",
  ready: "bg-sky-500",
  stale: "bg-amber-500",
  absent: "bg-amber-500",
  // Gris a propósito: "no se puede verificar" no es "funcionando" ni "roto".
  // Pintarlo de cualquiera de esos dos sería reinventar la mentira que la
  // residencia probada vino a sacar.
  unknown: "bg-slate-400",
};

const LABEL = RESIDENCY_LABEL;

/** Mismo formato de miles que el resto del panel (`toLocaleString()` sin locale fija). */
function tokensTitle(residency: KernelResidency): string | undefined {
  if (residency.domain === null || residency.tokens === null) return undefined;
  return `${residency.tokens.toLocaleString()} tokens de ${residency.domain} servidos desde el KV`;
}

/**
 * El semáforo de verdad del kernel: cinco estados reales, no un booleano.
 *
 * `working` es el único caso verde y el único que afirma que el kernel
 * trabajó con el modelo local. Los demás muestran el `detail` que manda el
 * host, redactado en español — se pinta tal cual, no se reescribe acá.
 */
export function ResidencyIndicator({ residency }: { residency: KernelResidency }) {
  const isWorking = residency.state === "working";
  return (
    <div className="flex min-w-0 flex-col items-end gap-1">
      <span
        className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-edge bg-field px-2 py-0.5 text-2xs font-semibold text-ink-muted"
        title={isWorking ? tokensTitle(residency) : residency.detail}
      >
        <span
          aria-hidden="true"
          data-testid="residency-dot"
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT[residency.state]}`}
        />
        {LABEL[residency.state]}
      </span>
      {/* El detalle se envuelve en vez de recortarse: a 1024 px un "inyección
          por texto" cortado en "inyecci…" es información a medias. `min-w-0`
          deja que la columna ceda ancho y `break-words` reparte el texto. */}
      <span className="break-words text-right text-2xs text-ink-faint" title={residency.detail}>
        {residency.detail}
      </span>
    </div>
  );
}
