import { useState } from "react";

import { IconHandStop } from "@tabler/icons-react";

import { folderName } from "../../app/folderName";
import { PERMISSION_CARD, PERMISSION_PRIMARY, PERMISSION_SECONDARY } from "../editor/permissionCard";
import type { WorkPermissionRequest } from "./ChatPanel";

/**
 * El permiso para cambiar archivos, en el momento de mandar el pedido (#20): antes llegaba
 * minutos después, cuando al programador le tocaba escribir, y si no estabas mirando la tarea
 * quedaba frenada esperándote.
 */
export function WorkPermissionCard({
  request,
  onAnswer,
}: {
  request: WorkPermissionRequest;
  onAnswer: (answer: "once" | "always" | "no") => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const answer = (value: "once" | "always" | "no") => {
    setBusy(true);
    void onAnswer(value).finally(() => setBusy(false));
  };
  return (
    <section
      aria-label="Permiso para cambiar archivos"
      className={PERMISSION_CARD}
    >
      <div className="flex flex-col gap-1">
        {/* El pedido, porque el cuadro ya se vació al mandarlo (17/11). */}
        <p className="whitespace-pre-wrap text-sm text-(--ed-read)">{request.objective}</p>
        <span className="flex items-center gap-1.5 font-medium">
          <IconHandStop size={14} stroke={1.75} aria-hidden className="shrink-0 text-amber-400" />
          ¿Dejás que cambie archivos en {folderName(request.folder)}?
        </span>
        <span className="text-(--ed-muted)">
          Trabaja en una copia aparte de tu carpeta: nada llega a tus archivos hasta que toques Integrar.
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={PERMISSION_PRIMARY} disabled={busy} onClick={() => answer("once")}>
          Permitir
        </button>
        <button type="button" className={PERMISSION_SECONDARY} disabled={busy} onClick={() => answer("always")}>
          Permitir siempre en esta carpeta
        </button>
        <button type="button" className={PERMISSION_SECONDARY} disabled={busy} onClick={() => answer("no")}>
          Cancelar
        </button>
      </div>
    </section>
  );
}
