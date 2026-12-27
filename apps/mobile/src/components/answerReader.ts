import type { AudioSource, AudioStatus } from "expo-audio";

/** Qué respuesta se está leyendo y cuál no se pudo leer (su dirección de audio en el host). */
export interface ReadingState {
  reading: string | null;
  failed: string | null;
}

interface ReaderPlayer {
  replace: (source: AudioSource) => void;
  play: () => void;
  pause: () => void;
}

/**
 * El orden de «leer en voz alta», sin React: el audio tarda en llegar (la PC lo arma, y afuera viaja por el
 * relevo), y mientras tanto se puede cortar o pedir otra respuesta. Sólo suena el último pedido, y lo que
 * falla se dice en vez de apagarse callado.
 */
export class AnswerReader {
  private turn = 0;
  private state: ReadingState = { reading: null, failed: null };

  constructor(
    private readonly player: ReaderPlayer,
    private readonly source: (speechPath: string) => Promise<AudioSource>,
    private readonly onChange: (state: ReadingState) => void,
  ) {}

  async read(speechPath: string): Promise<void> {
    const mine = ++this.turn;
    if (this.state.reading) this.player.pause();
    this.set({ reading: speechPath, failed: null });
    try {
      const source = await this.source(speechPath);
      if (mine !== this.turn) return;
      this.player.replace(source);
      this.player.play();
    } catch (error) {
      if (mine === this.turn) this.fail(error);
    }
  }

  stop(): void {
    this.turn += 1;
    this.player.pause();
    this.set({ reading: null, failed: null });
  }

  /** Lo que avisa el reproductor: terminó, o no pudo con el audio (la PC no contestó, no hay voz). */
  status(status: Pick<AudioStatus, "didJustFinish" | "error">): void {
    if (!this.state.reading) return;
    if (status.error) this.fail(status.error);
    else if (status.didJustFinish) this.set({ reading: null, failed: null });
  }

  private fail(error: unknown): void {
    console.warn("Daimon: no se pudo leer la respuesta en voz alta:", error);
    this.set({ reading: null, failed: this.state.reading });
  }

  private set(state: ReadingState): void {
    this.state = state;
    this.onChange(state);
  }
}
