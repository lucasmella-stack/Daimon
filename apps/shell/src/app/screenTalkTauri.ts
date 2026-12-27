import { emit, listen } from "@tauri-apps/api/event";

import type { TalkBus } from "./screenTalk";

/** El bus de `screenTalk` sobre los eventos de Tauri, que llegan a todas las ventanas. */
export function tauriTalkBus(): TalkBus {
  return {
    emit: (event, payload) => {
      void emit(event, payload).catch(() => {});
    },
    listen: (event, listener) => {
      const off = listen(event, (message) => listener(message.payload as never));
      // Fuera de Tauri (los tests, un navegador) no hay bus: que no quede un rechazo suelto.
      off.catch(() => {});
      return () => {
        void off.then((unlisten) => unlisten()).catch(() => {});
      };
    },
  };
}
