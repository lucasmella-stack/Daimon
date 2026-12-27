import { useEffect, useRef } from "react";

import { fetchJson } from "../app/http";
import type { ProactiveNotification } from "../app/proactive";
import type { ProposalTypeId } from "../app/settingsTypes";
import { LOCAL_HOST_BASE_URL } from "../voice/endpoints";

/** La primera vuelta espera a que la app termine de arrancar: el escaneo corre git en cada repo. */
export const PRIMERA_VUELTA_MS = 60_000;
/** Una propuesta queda a la vista hasta que la contestes, o una hora. */
const AVISO_DURA_MS = 60 * 60_000;
/** Lo visto se olvida a los 30 días: un aviso descartado vuelve sólo si la propuesta cambió. */
const VISTO_DURA_MS = 30 * 24 * 60 * 60_000;
const CLAVE_VISTAS = "daimon.propuestas.vistas";
const TIPOS_ESCANEO: ProposalTypeId[] = ["cleanup", "repos", "system", "drivers"];

interface PropuestaDelHost {
  type: string;
  title: string;
  description: string;
  executable: boolean;
}

function leerVistas(ahora: number): Record<string, number> {
  try {
    const dato = JSON.parse(localStorage.getItem(CLAVE_VISTAS) ?? "{}") as unknown;
    if (!dato || typeof dato !== "object") return {};
    return Object.fromEntries(
      Object.entries(dato as Record<string, number>).filter(([, t]) => ahora - t < VISTO_DURA_MS),
    );
  } catch {
    return {};
  }
}

/**
 * Las propuestas avisan en la campanita o el monitorcito, como los arreglos de la PC.
 * Con el modo proactivo prendido, cada `cadaMs` pide al host un escaneo de los tipos prendidos y
 * avisa cada propuesta una sola vez: la clave es el tipo y el título, que lleva el número
 * («102 cambios sin commitear»), así que vuelve a avisar sólo si algo cambió.
 */
export function usePropuestasAvisos({
  enabled,
  types,
  canExecute,
  cadaMs,
  quiet,
  notify,
}: {
  enabled: boolean;
  types: ProposalTypeId[];
  canExecute: (type: ProposalTypeId) => boolean;
  cadaMs: number;
  /** Horario de no molestar: esa vuelta no escanea. */
  quiet: () => boolean;
  notify: (n: ProactiveNotification) => void;
}): void {
  const ultimos = useRef({ canExecute, quiet, notify });
  ultimos.current = { canExecute, quiet, notify };
  const pedidos = types.filter((t) => TIPOS_ESCANEO.includes(t));
  const clavePedidos = pedidos.join(",");

  useEffect(() => {
    if (!enabled || clavePedidos === "") return;
    const tipos = clavePedidos.split(",");
    let vivo = true;
    const vuelta = async () => {
      if (ultimos.current.quiet()) return;
      try {
        const data = await fetchJson<{ proposals?: PropuestaDelHost[] }>(`${LOCAL_HOST_BASE_URL}/v1/proposals/scan`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ types: tipos }),
        });
        if (!vivo) return;
        const ahora = Date.now();
        const vistas = leerVistas(ahora);
        for (const p of data.proposals ?? []) {
          if (!TIPOS_ESCANEO.includes(p.type as ProposalTypeId)) continue;
          const tipo = p.type as ProposalTypeId;
          const clave = `${tipo}:${p.title}`;
          if (vistas[clave]) continue;
          vistas[clave] = ahora;
          ultimos.current.notify({
            id: `propuesta-${clave}`,
            type: "task",
            text: p.description,
            createdAt: ahora,
            expiresAt: ahora + AVISO_DURA_MS,
            propuesta: {
              type: tipo,
              title: p.title,
              description: p.description,
              executable: p.executable && ultimos.current.canExecute(tipo),
            },
          });
        }
        localStorage.setItem(CLAVE_VISTAS, JSON.stringify(vistas));
      } catch {
        // Host apagado o el escaneo falló: esta vuelta no avisa.
      }
    };
    let reloj = 0;
    const primera = window.setTimeout(() => {
      void vuelta();
      reloj = window.setInterval(() => void vuelta(), cadaMs);
    }, PRIMERA_VUELTA_MS);
    return () => {
      vivo = false;
      window.clearTimeout(primera);
      window.clearInterval(reloj);
    };
  }, [enabled, clavePedidos, cadaMs]);
}
