import { useEffect, useRef } from "react";
import { botNotices } from "@daimon/core";

import type { Bot } from "../app/botsApi";
import type { ProactiveNotification } from "../app/proactive";

/** Lo que dijo un bot espera a que la persona vuelva a la compu. */
const AVISO_DURA_MS = 8 * 60 * 60_000;

/**
 * Avisa en la campanita y en la pantallita cuando un bot terminó o espera a la persona (Lucas,
 * 23/12), si tiene las notificaciones prendidas y no se está mirando su charla.
 */
export function useBotAvisos({
  bots,
  available,
  openThread,
  notify,
}: {
  bots: Bot[];
  /** Si la lista ya se leyó: antes, comparar daría por nuevo todo lo que había. */
  available: boolean | null;
  /** La charla a la vista, con la app al frente; `null` si no se mira ninguna. */
  openThread: string | null;
  notify: (notification: ProactiveNotification) => void;
}): void {
  const previous = useRef<Bot[] | null>(null);
  const latest = useRef({ openThread, notify });
  latest.current = { openThread, notify };

  useEffect(() => {
    if (!available) return;
    const now = Date.now();
    for (const notice of botNotices(previous.current, bots, latest.current.openThread)) {
      latest.current.notify({
        id: `bot-${notice.botId}-${now}`,
        type: "task",
        text: notice.body,
        createdAt: now,
        expiresAt: now + AVISO_DURA_MS,
        private: true,
        bot: { id: notice.botId, name: notice.title },
      });
    }
    previous.current = bots;
  }, [bots, available]);
}
