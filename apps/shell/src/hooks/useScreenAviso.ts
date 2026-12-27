import { useCallback, useEffect, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";

import type { AccionAviso } from "../app/proactive";
import {
  EVENTO_AVISOS,
  EVENTO_AVISO_ELEGIDO,
  EVENTO_AVISO_PEDIR,
  EVENTO_AVISOS_CERRAR,
  type AvisoPantallita,
} from "./useExternalScreenAvisos";

/** Qué muestra la pantallita de los avisos: sólo el número, la lista o el diálogo de uno. */
export type VistaAvisos = "cerrado" | "lista" | "aviso";

export interface ScreenAvisos {
  avisos: AvisoPantallita[];
  vista: VistaAvisos;
  /** El aviso con el diálogo abierto. */
  abierto: AvisoPantallita | null;
  /** Tocar el monitor: abre la lista, o la cierra. */
  tocarMonitor: () => void;
  /** Elegir uno de la lista: recién ahí se abre su diálogo. */
  abrir: (id: string) => void;
  /** Una opción del diálogo: va a la app. */
  elegir: (accion: AccionAviso) => void;
  /** La cruz: no quiero ver los avisos. */
  cerrarTodos: () => void;
}

/**
 * Los avisos en la pantallita de afuera: aparece con el número, sin abrir nada;
 * al tocarla, la lista, uno arriba del otro; al elegir uno, su diálogo con las opciones. Los manda
 * la app, que tiene la bandeja, y lo que se toca vuelve a ella. Al abrir los pide, por si salieron
 * antes de que esta ventana escuchara.
 */
export function useScreenAviso(): ScreenAvisos {
  const [avisos, setAvisos] = useState<AvisoPantallita[]>([]);
  const [lista, setLista] = useState(false);
  const [abiertoId, setAbiertoId] = useState<string | null>(null);

  useEffect(() => {
    const off = listen<AvisoPantallita[] | null>(EVENTO_AVISOS, ({ payload }) => setAvisos(payload ?? []));
    void off.then(() => emit(EVENTO_AVISO_PEDIR, null)).catch(() => {});
    return () => {
      void off.then((unlisten) => unlisten()).catch(() => {});
    };
  }, []);

  const abierto = avisos.find((a) => a.id === abiertoId) ?? null;
  // Sin avisos no hay lista; si el abierto se fue (ya se contestó), se vuelve a la lista.
  const vista: VistaAvisos = avisos.length === 0 ? "cerrado" : abierto ? "aviso" : lista ? "lista" : "cerrado";
  useEffect(() => {
    if (abiertoId && !abierto) {
      setAbiertoId(null);
      setLista(avisos.length > 0);
    }
  }, [abierto, abiertoId, avisos.length]);

  const tocarMonitor = useCallback(() => {
    setAbiertoId(null);
    setLista((abierta) => !abierta && !abiertoId);
  }, [abiertoId]);
  const abrir = useCallback((id: string) => setAbiertoId(id), []);
  const elegir = useCallback(
    (accion: AccionAviso) => {
      if (!abierto) return;
      void emit(EVENTO_AVISO_ELEGIDO, { id: abierto.id, accion }).catch(() => {});
    },
    [abierto],
  );
  const cerrarTodos = useCallback(() => {
    setAbiertoId(null);
    setLista(false);
    void emit(EVENTO_AVISOS_CERRAR, null).catch(() => {});
  }, []);

  return { avisos, vista, abierto, tocarMonitor, abrir, elegir, cerrarTodos };
}
