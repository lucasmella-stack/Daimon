import { useCallback, useEffect, useRef, useState } from "react";

import { logger } from "../app/logger";
import type { PhotoAttachment } from "../app/photoAttachment";

/**
 * Los mensajes que se escriben mientras Daimon piensa o trabaja: esperan su turno y salen solos, en
 * orden, cuando termina lo que está en curso — como en Claude. No depende del modelo:
 * la cola vive en la caja de texto, y cada mensaje sale por el mismo camino que si se mandara a mano.
 */
export type QueueMode = "chat" | "work";

export interface QueuedMessage {
  id: string;
  text: string;
  /** Adónde iba cuando se escribió: un pedido de Work sigue siendo de Work aunque después se pase a Chat. */
  mode: QueueMode;
  /** La foto que iba con un pedido de Work. */
  photo?: PhotoAttachment;
}

/** Si después de mandar no se ve ocupado en este rato, se da por terminado igual (un error, un pedido que no arrancó). */
export const SETTLE_MS = 1500;

let counter = 0;
const nextId = () => `cola-${Date.now().toString(36)}-${(counter += 1)}`;

export function useMessageQueue(
  busy: Record<QueueMode, boolean>,
  deliver: (message: QueuedMessage) => Promise<void>,
  /** La conversación: si cambia, lo que esperaba no sale en la nueva; se le pasa a `onDropped`. */
  thread = 0,
  onDropped?: (messages: QueuedMessage[]) => void,
) {
  const [queue, setQueue] = useState<QueuedMessage[]>([]);
  const [seenThread, setSeenThread] = useState(thread);
  // Lo que se sacó al cambiar de chat; se entrega en un efecto (en el render sólo se vacía).
  const [dropped, setDropped] = useState<QueuedMessage[]>([]);
  if (seenThread !== thread) {
    // Durante el render, antes de que el efecto de abajo llegue a mandar la cabeza en el chat nuevo.
    setSeenThread(thread);
    if (queue.length > 0) {
      setDropped(queue);
      setQueue([]);
    }
  }
  const onDroppedRef = useRef(onDropped);
  onDroppedRef.current = onDropped;
  useEffect(() => {
    if (dropped.length === 0) return;
    onDroppedRef.current?.(dropped);
    setDropped([]);
  }, [dropped]);
  // El que salió y todavía no se vio en curso: mientras tanto no sale el siguiente.
  const inFlight = useRef<{ mode: QueueMode; settled: boolean; timer?: ReturnType<typeof setTimeout> } | null>(null);
  const [tick, setTick] = useState(0);
  const deliverRef = useRef(deliver);
  deliverRef.current = deliver;

  const droppedThread = useRef(thread);
  useEffect(() => {
    if (droppedThread.current === thread) return;
    droppedThread.current = thread;
    if (inFlight.current?.timer) clearTimeout(inFlight.current.timer);
    inFlight.current = null;
  }, [thread]);

  const release = useCallback(() => {
    if (inFlight.current?.timer) clearTimeout(inFlight.current.timer);
    inFlight.current = null;
    setTick((tick) => tick + 1);
  }, []);

  // Ya se lo ve en curso: el próximo espera a que vuelva a estar libre.
  const current = inFlight.current;
  useEffect(() => {
    if (current && current.settled && busy[current.mode]) release();
  });

  const head = queue[0];
  const headBusy = head ? busy[head.mode] : true;
  useEffect(() => {
    if (!head || headBusy || inFlight.current) return;
    const flight: { mode: QueueMode; settled: boolean; timer?: ReturnType<typeof setTimeout> } = {
      mode: head.mode,
      settled: false,
    };
    inFlight.current = flight;
    setQueue((rest) => rest.filter((item) => item.id !== head.id));
    const done = () => {
      if (inFlight.current !== flight) return;
      flight.settled = true;
      flight.timer = setTimeout(() => {
        if (inFlight.current === flight) release();
      }, SETTLE_MS);
      setTick((tick) => tick + 1);
    };
    // Quien entrega muestra su propio error en la caja; acá sólo se deja constancia y la cola sigue.
    void deliverRef.current(head).then(done, (error: unknown) => {
      logger.warn("No salió un mensaje de la cola:", error);
      done();
    });
  }, [head, headBusy, release, tick]);

  useEffect(() => () => {
    if (inFlight.current?.timer) clearTimeout(inFlight.current.timer);
  }, []);

  return {
    queue,
    enqueue: (text: string, mode: QueueMode, photo?: PhotoAttachment) =>
      setQueue((rest) => [...rest, { id: nextId(), text, mode, ...(photo ? { photo } : {}) }]),
    remove: (id: string) => setQueue((rest) => rest.filter((item) => item.id !== id)),
    /** Sacarlo de la cola para corregirlo: vuelve a la caja de texto. */
    take: (id: string): QueuedMessage | null => {
      const found = queue.find((item) => item.id === id) ?? null;
      if (found) setQueue((rest) => rest.filter((item) => item.id !== id));
      return found;
    },
  };
}
