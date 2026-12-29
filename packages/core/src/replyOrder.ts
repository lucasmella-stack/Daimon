/**
 * El orden de las respuestas de un sondeo: una vieja que llega después de otra más nueva no la pisa.
 *
 * Se mira la más nueva que ya LLEGÓ, no la última que salió: con el host lento (la PC cargada) o con
 * poca señal siempre hay otra consulta en camino, y se descartaban todas. La tarea terminaba y la
 * pantalla seguía «trabajando» para siempre (28/12/2026).
 */
export interface ReplyOrder {
  /** Sale una consulta: devuelve su número. */
  start: () => number;
  /** Llegó la respuesta de esa consulta: `true` si vale. Se puede preguntar más de una vez. */
  accept: (turn: number) => boolean;
  /** Algo cambió de este lado: lo que ya había salido trae lo de antes y no vale. */
  discardPending: () => void;
}

export function replyOrder(): ReplyOrder {
  let started = 0;
  let oldestValid = 0;
  return {
    start: () => ++started,
    accept: (turn) => {
      if (turn < oldestValid) return false;
      oldestValid = turn;
      return true;
    },
    discardPending: () => {
      oldestValid = started + 1;
    },
  };
}
