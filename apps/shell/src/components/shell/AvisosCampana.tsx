import { useEffect, useState, useSyncExternalStore } from "react";
import { IconBell } from "@tabler/icons-react";

import type { ProactiveNotification } from "../../app/proactive";
import { AvisoCaja, type AvisoAcciones } from "../bubble/AvisoCaja.js";

// Si la campanita está a la vista: sólo se monta en escritorio y con la barra de arriba. Mientras
// esté, el monitorcito de adentro no repite los avisos.
let montadas = 0;
const oyentes = new Set<() => void>();
function avisar() {
  oyentes.forEach((oyente) => oyente());
}

export function useHayCampana(): boolean {
  return useSyncExternalStore(
    (oyente) => {
      oyentes.add(oyente);
      return () => oyentes.delete(oyente);
    },
    () => montadas > 0,
  );
}

/**
 * Los avisos de Daimon con la app al frente: una campanita arriba a la derecha, al lado de
 * minimizar (Lucas, 16/12, con la captura). El número dice cuántos hay; el último abre solo en la
 * misma caja de diálogo del chat, con las opciones adentro. Tocar la campana la esconde o la muestra.
 */
export function AvisosCampana({ avisos, ...acciones }: { avisos: ProactiveNotification[] } & AvisoAcciones) {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    montadas += 1;
    avisar();
    return () => {
      montadas -= 1;
      avisar();
    };
  }, []);
  const ultimo = avisos[avisos.length - 1];
  // Un aviso nuevo vuelve a abrir la caja aunque la anterior se haya escondido.
  useEffect(() => setOpen(true), [ultimo?.id]);
  const cuantos = avisos.length;
  return (
    <div className="relative flex h-full items-center">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={cuantos > 0 ? open : undefined}
        aria-label={cuantos > 0 ? `${cuantos} notificaciones` : "Notificaciones"}
        title="Notificaciones"
        className={`relative flex h-7 w-7 items-center justify-center rounded-md transition hover:bg-field focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ink-soft ${cuantos > 0 ? "text-ink" : "text-ink-faint hover:text-ink-soft"}`}
      >
        <IconBell size={15} stroke={1.8} />
        {cuantos > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-400 px-1 text-[10px] font-black leading-none text-black">
            {cuantos}
          </span>
        )}
      </button>
      {ultimo && open && (
        // Debajo de la fila de botones de la vista (hasta 60 px): se abre sola y tapaba Terminal, Cambios o Git
        // del Editor, y Conectar o Programadas de un bot, hasta que se iba.
        <div className="absolute right-0 top-full z-50 mt-16">
          <AvisoCaja aviso={ultimo} {...acciones} />
        </div>
      )}
    </div>
  );
}
