/**
 * Los mensajes que se mandan mientras Daimon contesta: esperan su turno y salen solos, en orden,
 * cuando termina lo que está en curso — como la cola del escritorio (`apps/shell/src/hooks/useMessageQueue.ts`).
 * Sin React: la pantalla la envuelve con `useMessageQueue` y la lógica se prueba en node.
 */
export interface QueuedMessage {
  id: string;
  text: string;
  /** La foto que iba con el mensaje (data URL), si había. */
  image: string | null;
}

export interface MessageQueueOptions {
  /** Manda el mensaje y espera el turno entero. `false` si no salió. */
  deliver: (message: QueuedMessage) => Promise<boolean>;
  /** Cada cambio de la cola, para redibujar. */
  onChange?: (items: QueuedMessage[]) => void;
  /** Uno no salió: él y los que esperaban vuelven a quien escribió, en orden. */
  onFailed?: (items: QueuedMessage[]) => void;
}

let counter = 0;
const nextId = () => `cola-${Date.now().toString(36)}-${(counter += 1)}`;

export class MessageQueue {
  items: QueuedMessage[] = [];
  private idle = false;
  private running = false;
  /** Sube al cambiar de charla: un envío en curso de la vieja no sigue con la cola de la nueva. */
  private generation = 0;

  constructor(private readonly options: MessageQueueOptions) {}

  enqueue(text: string, image: string | null): void {
    this.set([...this.items, { id: nextId(), text, image }]);
    void this.pump();
  }

  remove(id: string): void {
    this.set(this.items.filter((item) => item.id !== id));
  }

  /** Sacarlo de la cola para corregirlo: vuelve a la caja. */
  take(id: string): QueuedMessage | null {
    const found = this.items.find((item) => item.id === id) ?? null;
    if (found) this.remove(id);
    return found;
  }

  /** Lo que esperaba, fuera: se cambió de charla y no tiene que salir en la nueva. */
  drop(): QueuedMessage[] {
    const dropped = this.items;
    this.generation += 1;
    this.set([]);
    return dropped;
  }

  setIdle(idle: boolean): void {
    this.idle = idle;
    void this.pump();
  }

  private set(items: QueuedMessage[]): void {
    this.items = items;
    this.options.onChange?.(items);
  }

  private async pump(): Promise<void> {
    if (this.running || !this.idle || this.items.length === 0) return;
    this.running = true;
    const generation = this.generation;
    try {
      // `deliver` espera el turno entero: cuando vuelve, el chat ya está libre para el siguiente.
      while (this.items.length > 0 && generation === this.generation) {
        const [head, ...rest] = this.items as [QueuedMessage, ...QueuedMessage[]];
        this.set(rest);
        const ok = await this.options.deliver(head).catch(() => false);
        if (!ok && generation === this.generation) {
          const failed = [head, ...this.items];
          this.set([]);
          this.options.onFailed?.(failed);
          return;
        }
      }
    } finally {
      this.running = false;
    }
    // Se cambió de charla mientras salía uno de la vieja: lo nuevo sale ahora, en su charla.
    if (generation !== this.generation) void this.pump();
  }
}
