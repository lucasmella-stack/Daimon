import { useEffect, useRef } from "react";
import { emit, listen } from "@tauri-apps/api/event";

import { opcionesDeAviso, type AccionAviso, type OpcionAviso, type ProactiveNotification } from "../app/proactive";

/** La app le manda a la pantallita la lista de avisos (vacía si no hay). */
export const EVENTO_AVISOS = "daimon-screen-avisos";
/** La pantallita le cuenta a la app qué opción se tocó. */
export const EVENTO_AVISO_ELEGIDO = "daimon-screen-aviso-elegido";
/** La pantallita recién abierta pide los avisos: los que salieron antes de que escuchara se perdían. */
export const EVENTO_AVISO_PEDIR = "daimon-screen-aviso-pedir";
/** La cruz de la pantallita: no quiero ver los avisos, se descartan todos. */
export const EVENTO_AVISOS_CERRAR = "daimon-screen-avisos-cerrar";

/** Cuánto entra en una línea de la lista de la pantallita. */
const TITULO_MAX = 60;

/** Lo que viaja a la pantallita: sólo datos, las opciones sin funciones. */
export interface AvisoPantallita {
  id: string;
  /** Una línea para la lista; el texto entero va al diálogo. */
  titulo: string;
  text: string;
  private: boolean;
  opciones: OpcionAviso[];
}

function tituloDe(n: ProactiveNotification): string {
  const base = n.propuesta?.title ?? (n.bot ? `${n.bot.name}: ${n.text}` : n.text);
  return base.length > TITULO_MAX ? `${base.slice(0, TITULO_MAX - 1).trimEnd()}…` : base;
}

/** La lista para la pantallita: el aviso más nuevo primero. */
export function avisosParaPantallita(avisos: ProactiveNotification[]): AvisoPantallita[] {
  return [...avisos].reverse().map((n) => ({
    id: n.id,
    titulo: tituloDe(n),
    text: n.text,
    private: Boolean(n.private),
    opciones: opcionesDeAviso(n),
  }));
}

/**
 * Los avisos con la app atrás (16/12): la lista va a la pantallita de afuera, que muestra el
 * número; al tocarla, la lista, y al elegir uno, su diálogo. Lo que se toca vuelve acá. La
 * pantallita es otro webview: van por eventos de Tauri.
 */
export function useExternalScreenAvisos({
  avisos,
  onAct,
  onDismiss,
  onOpen,
  onDismissAll,
}: {
  avisos: ProactiveNotification[];
  onAct: (id: string) => void;
  onDismiss: (id: string) => void;
  onOpen: (id: string) => void;
  onDismissAll: () => void;
}): void {
  const lista = avisosParaPantallita(avisos);
  const clave = JSON.stringify(lista);
  const ultima = useRef(lista);
  ultima.current = lista;
  const hacer = useRef({ onAct, onDismiss, onOpen, onDismissAll });
  hacer.current = { onAct, onDismiss, onOpen, onDismissAll };

  useEffect(() => {
    void emit(EVENTO_AVISOS, ultima.current).catch(() => {
      // Fuera de Tauri no hay pantallita a la que avisarle.
    });
  }, [clave]);

  useEffect(() => {
    const elegido = listen<{ id: string; accion: AccionAviso }>(EVENTO_AVISO_ELEGIDO, ({ payload }) => {
      const { onAct: act, onDismiss: dismiss, onOpen: open } = hacer.current;
      ({ act, dismiss, open })[payload.accion]?.(payload.id);
    });
    const pedir = listen(EVENTO_AVISO_PEDIR, () => {
      void emit(EVENTO_AVISOS, ultima.current).catch(() => {});
    });
    const cerrar = listen(EVENTO_AVISOS_CERRAR, () => hacer.current.onDismissAll());
    // Fuera de Tauri no hay pantallita que escuchar.
    const oyentes = [elegido, pedir, cerrar].map((oyente) => oyente.catch(() => undefined));
    return () => {
      for (const oyente of oyentes) void oyente.then((unlisten) => unlisten?.()).catch(() => {});
    };
  }, []);
}
