/**
 * Cursor de programación compartido entre frases.
 *
 * Una respuesta se dice oración por oración. Si cada una se programa recién
 * cuando la anterior terminó de sonar, entre las dos queda un hueco: el que
 * tarda la caché en leerse, el audio en decodificarse y —sobre todo— la
 * latencia de salida del sistema, que con un parlante Bluetooth son cientos
 * de milisegundos. El párrafo sale "frase, pausa, frase".
 *
 * La línea de tiempo guarda en qué instante del reloj del AudioContext
 * termina lo último programado, así la frase siguiente se puede programar
 * PARA ESE INSTANTE mientras la actual todavía suena. El audio queda pegado.
 */
export class AudioTimeline {
  /** Instante (reloj del AudioContext) en que termina lo último programado. */
  private cursor = 0;

  constructor(private readonly leadInSeconds: number) {}

  get endsAt(): number {
    return this.cursor;
  }

  /**
   * Reserva `durationSeconds` y devuelve cuándo arrancan: justo después de lo
   * ya programado, o desde el reloj actual si la línea de tiempo se vació
   * (silencio previo, o el reloj pasó de largo mientras no había nada).
   */
  reserve(durationSeconds: number, currentTime: number): number {
    const startAt = Math.max(this.cursor, currentTime + this.leadInSeconds);
    this.cursor = startAt + durationSeconds;
    return startAt;
  }

  /** Cuánto falta para que no quede nada sonando. */
  remainingSeconds(currentTime: number): number {
    return Math.max(0, this.cursor - currentTime);
  }

  /** Se cortó la voz: lo que venga arranca de cero. */
  clear(): void {
    this.cursor = 0;
  }
}
