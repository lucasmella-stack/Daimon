import type { ReactNode } from "react";

interface ComposerTrayProps {
  /** Dónde vive la bandeja respecto de la caja: arriba (dictado) o abajo (carpeta/chip). */
  side: "top" | "bottom";
  /** Abierta se desliza desde detrás de la caja; cerrada colapsa y queda inerte. */
  open: boolean;
  /** `warn` tiñe sólo el borde de la bandeja (falta el proyecto en modo Work). */
  tone?: "neutral" | "warn";
  children: ReactNode;
}

/**
 * La bandeja que sale deslizándose DESDE DETRÁS de la caja del composer
 * (patrón "A tray slides out from behind"): un contenedor más apagado que la
 * caja, más angosto (`mx-3`), pegado a ella y metido por debajo/encima con un
 * margen negativo de solape — la caja, con `relative z-10`, lo pinta por
 * encima, así que lo único visible de la bandeja es lo que asoma.
 *
 * La animación es `grid-template-rows` 0fr → 1fr más opacidad y un
 * desplazamiento de translate (≈200ms ease-out). La fila colapsada mide 0 y el `overflow-hidden`
 * recorta el contenido, pero eso no alcanza para accesibilidad: los hijos siguen
 * montados (si no, no podría animarse el primer `open`), así que con
 * `inert` + `aria-hidden` dejan de ser focuseables y de anunciarse.
 *
 * `relative z-0` acá y `relative z-10` en la caja es lo que define "detrás":
 * mismo contexto de apilamiento, gana el z-index mayor.
 */
export function ComposerTray({ side, open, tone = "neutral", children }: ComposerTrayProps) {
  const abajo = side === "bottom";
  // El margen de solape sólo cuando está abierta: cerrada el envoltorio tiene
  // que medir 0 de alto, o el negativo correría la caja 16px sin que se vea
  // ningún aviso (y saltaría el espaciado de siempre del input).
  const solape = !open ? "" : abajo ? "-mt-4" : "-mb-4";
  // Espejo por lado: la inferior asoma por abajo con esquinas de abajo, la
  // superior por arriba. Sin borde en el lado que se encuentra con la caja.
  const forma = abajo
    ? "rounded-b-[1.2rem] border-t-0 pt-5 pb-2"
    : "rounded-t-[1.2rem] border-b-0 pt-2 pb-5";
  // `warn` tiñe sólo el borde (el texto y los botones los pone el llamador).
  const borde = tone === "warn" ? "border-red-400/30" : "border-composer-border";
  // Cerrada tira hacia la caja (para atrás); abierta se acomoda en su lugar.
  const corrimiento = !open
    ? abajo
      ? "-translate-y-2 opacity-0"
      : "translate-y-2 opacity-0"
    : "translate-y-0 opacity-100";

  return (
    <div
      data-composer-tray={side}
      aria-hidden={!open}
      // React 19: los hijos siguen montados para poder animar, pero con la
      // bandeja cerrada no deben recibir foco ni clicks.
      inert={!open}
      className={`relative z-0 mx-3 ${solape} grid ${open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"} transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none`}
    >
      {/* El recorte es lo que esconde el contenido mientras la fila mide 0;
          `min-h-0` porque por defecto el ítem de grilla no baja de su contenido. */}
      <div className="min-h-0 overflow-hidden">
        <div
          className={`border ${borde} ${forma} ${corrimiento} bg-field px-4 text-xs text-ink-faint transition-[opacity,transform,translate] duration-200 ease-out motion-reduce:transition-none`}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
