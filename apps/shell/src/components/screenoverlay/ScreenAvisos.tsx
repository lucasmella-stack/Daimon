import { IconX } from "@tabler/icons-react";

import { NumeroAvisos } from "../bubble/NumeroAvisos";

import type { AvisoPantallita } from "../../hooks/useExternalScreenAvisos";

/**
 * Cuántos avisos esperan, sobre el monitor: la pantallita aparece con el número y
 * no abre nada sola. La misma marca que lo proactivo dentro de la app: el número amarillo, solo.
 */
export function ScreenAvisosBadge({ cuantos }: { cuantos: number }) {
  return (
    <NumeroAvisos
      cuantos={cuantos}
      etiqueta={cuantos === 1 ? "1 aviso" : `${cuantos} avisos`}
      style={{ left: "50%", top: "50%", transform: "translate(calc(-50% + 36px), calc(-50% - 36px))" }}
      className="crt-led pointer-events-none absolute z-20"
    />
  );
}

/**
 * La lista de avisos al tocar la pantallita: uno arriba del otro, una línea cada uno, dentro de
 * la misma ventana ancha (con más de los que entran, se desplaza: la ventana no cambia de
 * tamaño). Elegir uno abre su diálogo; la cruz los quita todos.
 */
export function ScreenAvisosLista({
  avisos,
  onAbrir,
  onQuitar,
}: {
  avisos: AvisoPantallita[];
  onAbrir: (id: string) => void;
  onQuitar: () => void;
}) {
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col justify-center py-3 pr-3">
      <div className="gb-box flex max-h-full min-h-0 flex-col p-2">
        <div className="flex items-center justify-between px-1 pb-1 text-xs font-semibold text-ink-muted">
          <span>{avisos.length === 1 ? "1 aviso" : `${avisos.length} avisos`}</span>
          <button
            type="button"
            aria-label="Quitar los avisos"
            title="Quitar los avisos"
            onClick={onQuitar}
            className="rounded p-0.5 text-ink-muted transition hover:bg-ink/10 hover:text-ink"
          >
            <IconX size={14} />
          </button>
        </div>
        <ul aria-label="Avisos" className="min-h-0 overflow-y-auto">
          {avisos.map((a) => (
            <li key={a.id} className="border-t border-ink/15 first:border-t-0">
              <button
                type="button"
                onClick={() => onAbrir(a.id)}
                title={a.titulo}
                className="block h-9 w-full truncate rounded px-2 text-left text-sm text-ink transition hover:bg-ink/10 focus:outline-none focus-visible:bg-ink/10"
              >
                {a.titulo}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
