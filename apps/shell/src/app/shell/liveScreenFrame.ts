/**
 * Lo que la persona le señaló a Daimon desde la pantallita ("mirá esto").
 *
 * No abre un turno: se guarda acá y acompaña el PRÓXIMO mensaje de la persona,
 * que es quien dice qué quiere saber de "esto". El nombre viene de cuando la
 * pantallita también mandaba un vivo (un cuadro cada pocos segundos); ese vivo
 * se fue con su tablero el 6/10/2026 y acá queda sólo lo señalado.
 */

/**
 * Cuánto vale algo señalado ("mirá esto") si la persona todavía no dijo nada:
 * pasado este rato ya no es "esto".
 */
export const POINTED_FRAME_TTL_MS = 3 * 60_000;

/**
 * Lo crea `App` una vez y lo comparten los tres hooks que lo tocan: el que
 * recibe los cuadros de la pantallita, el que arma el turno y el que cambia de
 * conversación.
 */
export interface LiveFrameStore {
  /** Guarda lo que la persona señaló (y el punto, en el escritorio): acompaña su próximo mensaje. */
  point: (image: string, now?: number, pointer?: [number, number]) => void;
  /** Lo señalado, para el turno que empieza, si todavía vale. */
  fresh: (now?: number) => string | null;
  /** El punto señalado con lo de `fresh`, si vino y todavía vale (ahí actúa Daimon). */
  freshPointer: (now?: number) => [number, number] | null;
  /**
   * El mensaje que llevó ESA imagen ya salió: el siguiente no la repite. Si
   * mientras tanto se señaló otra cosa, esa queda.
   */
  consumePointed: (image: string) => void;
  /** Lo descarta: se guardó a Daimon o cambió la conversación. */
  reset: () => void;
}

export function createLiveFrameStore(): LiveFrameStore {
  let pointed: { image: string; at: number; pointer: [number, number] | null } | null = null;
  return {
    point: (image, now = Date.now(), pointer) => {
      pointed = { image, at: now, pointer: pointer ?? null };
    },
    freshPointer: (now = Date.now()) => (pointed && now - pointed.at <= POINTED_FRAME_TTL_MS ? pointed.pointer : null),
    consumePointed: (image) => {
      if (pointed?.image === image) pointed = null;
    },
    fresh: (now = Date.now()) => (pointed && now - pointed.at <= POINTED_FRAME_TTL_MS ? pointed.image : null),
    reset: () => {
      pointed = null;
    },
  };
}
