/**
 * Qué estados de una corrida o de una tarea ya no van a cambiar, en un solo lugar.
 *
 * Antes la misma lista estaba escrita en nueve archivos (el sondeo, el recuadro, el hilo, los dos
 * chats, el Resumen): un estado terminal nuevo del host había que acordarse de sumarlo en todos, y
 * donde faltara la corrida se seguía consultando para siempre o el recuadro no se cerraba (21/11).
 */
const FINISHED: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);

/** La corrida (o la tarea) terminó: bien, mal o cortada. Ya no produce nada nuevo. */
export function isFinished(status: string): boolean {
  return FINISHED.has(status);
}

/** La tarea ya no se va a hacer: terminó, o se la saltearon porque otra falló. */
export function isTaskClosed(status: string): boolean {
  return FINISHED.has(status) || status === 'skipped';
}
