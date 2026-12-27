import { useMemo } from "react";

import type { AnswerVoice } from "../app/answerVoice";
import { spokenSentences } from "../app/speech";
import type { VoiceHookResult } from "./useVoiceTypes";

/** «Leer en voz alta» de cualquier respuesta: de a una oración, como habla el chat. */
export function useAnswerVoice({ enqueueSpeak, cancelSpeech, state }: Pick<VoiceHookResult, "enqueueSpeak" | "cancelSpeech" | "state">): AnswerVoice {
  const busy = state === "thinking" || state === "speaking";
  return useMemo<AnswerVoice>(
    () => ({
      speak: (text, request) => {
        cancelSpeech();
        for (const sentence of spokenSentences(text)) void enqueueSpeak(sentence, request).catch(() => undefined);
      },
      stop: cancelSpeech,
      busy,
    }),
    [enqueueSpeak, cancelSpeech, busy],
  );
}
