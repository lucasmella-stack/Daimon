import { useEffect, useState } from "react";

import { logger } from "../app/logger";
import { LOCAL_TARGET } from "../app/modelTags";
import { getPhoneStt, setPhoneStt, setPhoneSttFallback, type PhoneSttFallback, type PhoneSttState } from "../app/sensesApi";
import { messageOf } from "../app/errorText";

/** El oído del teléfono desde la PC: su motor y qué hace si la PC no contesta. */
export function usePhoneStt() {
  const [state, setState] = useState<PhoneSttState | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    getPhoneStt()
      .then((next) => alive && setState(next))
      .catch((cause: unknown) => {
        logger.warn("No se pudo leer el oído del teléfono:", cause);
        if (alive) setError("el host no informa el oído del teléfono");
      });
    return () => {
      alive = false;
    };
  }, []);
  const run = async (change: Promise<PhoneSttState>) => {
    try {
      setState(await change);
      setError(null);
    } catch (cause) {
      setError(messageOf(cause, "no se pudo cambiar"));
    }
  };
  return {
    state,
    error,
    choose: (target: string, model: string | null) => run(setPhoneStt(target, model)),
    setFallback: (fallback: PhoneSttFallback) => run(setPhoneSttFallback(fallback)),
  };
}

export type PhoneStt = ReturnType<typeof usePhoneStt>;

/** Lo que dice la cajita: si sigue a la PC, o el motor propio. */
export function phoneSttStatus(state: PhoneSttState | null): string {
  if (!state) return "comprobando";
  if (state.follows_pc) return "igual que la PC";
  return state.route.target === LOCAL_TARGET ? "Whisper de la PC" : (state.route.model ?? state.route.target);
}

