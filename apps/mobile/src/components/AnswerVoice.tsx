import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useAudioPlayer } from "expo-audio";

import { audioSource } from "../relay/audioSource";
import { AnswerReader, type ReadingState } from "./answerReader";

interface AnswerVoice extends ReadingState {
  read: (speechPath: string) => void;
  stop: () => void;
}

const AnswerVoiceContext = createContext<AnswerVoice | null>(null);

/**
 * El «leer en voz alta» de las respuestas: un solo reproductor para toda la app, así leer una
 * respuesta corta la que se estaba leyendo (como `AnswerVoiceContext` del escritorio). El audio lo
 * da el host por la respuesta (`…/messages/{id}/speech`): lo dicho no viaja en la dirección.
 */
export function AnswerVoiceProvider({ children }: { children: ReactNode }) {
  const player = useAudioPlayer(null);
  const [state, setState] = useState<ReadingState>({ reading: null, failed: null });
  // Fuera de casa el audio se baja por el relevo antes de sonar (`audioSource`).
  const reader = useMemo(() => new AnswerReader(player, audioSource, setState), [player]);

  useEffect(() => {
    const subscription = player.addListener("playbackStatusUpdate", (status) => reader.status(status));
    return () => subscription.remove();
  }, [player, reader]);

  const value = useMemo(
    () => ({ ...state, read: (speechPath: string) => void reader.read(speechPath), stop: () => reader.stop() }),
    [reader, state],
  );
  return <AnswerVoiceContext.Provider value={value}>{children}</AnswerVoiceContext.Provider>;
}

export function useAnswerVoice(): AnswerVoice | null {
  return useContext(AnswerVoiceContext);
}
