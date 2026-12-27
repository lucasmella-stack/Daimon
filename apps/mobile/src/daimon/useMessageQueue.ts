import { useEffect, useRef, useState } from "react";

import { MessageQueue, type QueuedMessage } from "./messageQueue";

/** La cola en la pantalla: sale cuando el chat queda libre y se vacía si se cambia de charla. */
export function useMessageQueue({
  busy,
  chatId,
  deliver,
  onReturned,
}: {
  busy: boolean;
  chatId: string | null;
  deliver: (message: QueuedMessage) => Promise<boolean>;
  /** Lo que no salió o quedó de otra charla: vuelve a la caja. */
  onReturned: (items: QueuedMessage[]) => void;
}) {
  const [items, setItems] = useState<QueuedMessage[]>([]);
  const deliverRef = useRef(deliver);
  deliverRef.current = deliver;
  const returnedRef = useRef(onReturned);
  returnedRef.current = onReturned;
  const [queue] = useState(
    () =>
      new MessageQueue({
        deliver: (message) => deliverRef.current(message),
        onChange: setItems,
        onFailed: (failed) => returnedRef.current(failed),
      }),
  );

  useEffect(() => queue.setIdle(!busy), [busy, queue]);

  // De una charla a otra: lo que esperaba no sale en la nueva. De «nueva» a la recién creada es la misma.
  const lastChat = useRef(chatId);
  useEffect(() => {
    const before = lastChat.current;
    lastChat.current = chatId;
    if (before === null || before === chatId) return;
    const dropped = queue.drop();
    if (dropped.length > 0) returnedRef.current(dropped);
  }, [chatId, queue]);

  return {
    items,
    enqueue: (text: string, image: string | null) => queue.enqueue(text, image),
    remove: (id: string) => queue.remove(id),
    take: (id: string) => queue.take(id),
  };
}
