import { useEffect, useRef } from "react";

import type { ProactiveNotification, TrajeOfrece } from "../app/proactive";
import { getAvisoTraje } from "../app/trajeApi";

/** Cada cuánto se le pregunta al host si el traje tiene algo para decir. */
export const AVISOS_CADA_MS = 30_000;
/** Un aviso del traje dura más que un chiste: puede pedir un clic. */
const AVISO_DURA_MS = 10 * 60_000;
/** Un aviso que no es una acción del vigía (lento, la nube) vuelve a mostrarse pasado un día. */
const VISTO_DURA_MS = 24 * 60 * 60_000;
const CLAVE_VISTOS = "daimon.traje.avisosVistos";
const CLAVE_DESDE = "daimon.traje.avisosDesde";

function leerVistos(): Record<string, number> {
  try {
    const dato = JSON.parse(localStorage.getItem(CLAVE_VISTOS) ?? "{}") as unknown;
    return dato && typeof dato === "object" ? (dato as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function leerDesde(): number {
  const guardado = Number(localStorage.getItem(CLAVE_DESDE));
  // La primera vez, sólo lo de la última hora: no se repasa toda la historia del vigía.
  return Number.isFinite(guardado) && guardado > 0 ? guardado : Math.floor(Date.now() / 1000) - 3600;
}

/**
 * El traje avisa en el monitorcito (15/12): cada 30 s pregunta `/v1/traje/aviso` y, si hay algo
 * nuevo, lo muestra una sola vez. Con permiso para ejecutar (Ajustes → «Optimizar la PC»), el aviso
 * trae la acción que ofrece el traje; sin permiso, sólo avisa.
 */
export function useTrajeAvisos({
  enabled,
  canExecute,
  notify,
}: {
  enabled: boolean;
  canExecute: boolean;
  notify: (n: ProactiveNotification) => void;
}): void {
  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  useEffect(() => {
    if (!enabled) return;
    let vivo = true;
    const vuelta = async () => {
      try {
        const { aviso } = await getAvisoTraje(leerDesde());
        if (!vivo || !aviso) return;
        if (aviso.id.startsWith("accion:")) {
          localStorage.setItem(CLAVE_DESDE, aviso.id.slice("accion:".length));
        }
        const ahora = Date.now();
        const vistos = leerVistos();
        if (ahora - (vistos[aviso.id] ?? 0) < VISTO_DURA_MS) return;
        vistos[aviso.id] = ahora;
        localStorage.setItem(CLAVE_VISTOS, JSON.stringify(vistos));
        notifyRef.current({
          id: `traje-${aviso.id}-${ahora}`,
          type: "pc",
          text: aviso.texto,
          createdAt: ahora,
          expiresAt: ahora + AVISO_DURA_MS,
          traje: canExecute ? (aviso.accion as TrajeOfrece | null) : null,
        });
      } catch {
        // Host apagado o uno anterior al traje: esta vuelta no avisa.
      }
    };
    void vuelta();
    const reloj = window.setInterval(() => void vuelta(), AVISOS_CADA_MS);
    return () => {
      vivo = false;
      window.clearInterval(reloj);
    };
  }, [enabled, canExecute]);
}
