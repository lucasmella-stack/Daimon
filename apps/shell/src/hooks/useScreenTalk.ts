import { useEffect, useRef, useState } from "react";

import { createScreenTalk } from "../app/screenTalk";
import { tauriTalkBus } from "../app/screenTalkTauri";
import { WhisperSTT } from "../voice/WhisperSTT.js";
import { loadSttRoute, sttBaseUrl, sttHeaders } from "../voice/sttRoute.js";

/**
 * La pantallita graba lo que se dice con Alt+Z (ver `app/screenTalk.ts`): la principal está
 * oculta y WebKitGTK no le da el micrófono. Devuelve si está escuchando y con qué volumen,
 * para que la carita lo muestre.
 */
export function useScreenTalk(press?: {
  start: () => void;
  beforeSaid: () => Promise<void>;
  onError?: (message: string) => void;
}): {
  listening: boolean;
  amplitude: number;
} {
  const [state, setState] = useState({ listening: false, amplitude: 0 });
  // La estela de hablar (spec 2026-10-18): la última, sin rearmar la grabación cuando cambia.
  const latestPress = useRef(press);
  useEffect(() => {
    latestPress.current = press;
  });

  useEffect(() => {
    const talk = createScreenTalk({
      bus: tauriTalkBus(),
      createStt: (callbacks) => new WhisperSTT(callbacks, sttBaseUrl(), sttHeaders()),
      // Qué Whisper está elegido (local o de nube) se lee de nuevo en cada pulsación.
      prepare: loadSttRoute,
      onListening: (listening, amplitude) => setState({ listening, amplitude }),
      onError: (message) => latestPress.current?.onError?.(message),
      onPress: {
        start: () => latestPress.current?.start(),
        beforeSaid: async () => {
          await latestPress.current?.beforeSaid();
        },
      },
    });
    return talk.attach();
  }, []);

  return state;
}
