/** Un pedido que pasa de esto no va a volver: más que los 45 s que `pcFetch` espera a que la PC empiece. */
export const LOST_MS = 60_000;

/**
 * Repite `ask` cada `everyMs` sin amontonar: mientras el anterior no volvió, no sale otro. Android abre
 * cinco conexiones por servidor, y con las cinco esperando un mensaje o «Detener» hacen cola. De paso
 * llegan en orden: uno viejo no pisa a otro más nuevo. Devuelve cómo pararlo.
 */
export function repeat(ask: () => Promise<unknown>, everyMs: number): () => void {
  let waiting: symbol | null = null;
  const timer = setInterval(() => {
    if (waiting) return;
    const mine = Symbol();
    waiting = mine;
    const free = () => {
      if (waiting === mine) waiting = null;
    };
    const lost = setTimeout(free, LOST_MS);
    void ask()
      .catch((cause: unknown) => console.warn("Daimon: falló una consulta que se repite:", cause))
      .finally(() => {
        clearTimeout(lost);
        free();
      });
  }, everyMs);
  return () => clearInterval(timer);
}
