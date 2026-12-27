import { useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { BubbleState } from "@daimon/core";

import { deriveBubblePresentation, type BubblePresentation } from "../app/bubblePresentation";
import type { ChatHookResult } from "./useChat";
import type { VoiceHookResult } from "./useVoiceTypes";
import type { VoiceOrchestrationApi } from "./useVoiceOrchestration";

export interface ShellBubbleInput {
  chat: ChatHookResult;
  voice: VoiceHookResult;
  surface: VoiceOrchestrationApi;
}

export interface ShellBubbleApi {
  /** Estado que fuerzan los prompts de una sola pasada (ideas, automatizaciones). */
  manualState: BubbleState;
  setManualState: Dispatch<SetStateAction<BubbleState>>;
  presentation: BubblePresentation;
}

/** La carita: el estado que se fuerza a mano y lo que finalmente se muestra. */
export function useShellBubble({ chat, voice, surface }: ShellBubbleInput): ShellBubbleApi {
  const [manualState, setManualState] = useState<BubbleState>("idle");
  // Sólo se lee: hoy nadie escribe una amplitud manual (la real viene de la voz).
  const [manualAmp] = useState(0);

  const presentation = deriveBubblePresentation({
    manualState,
    manualAmp,
    voiceState: voice.state,
    voiceAmplitude: voice.amplitude,
    voiceIsListening: voice.isListening,
    voiceMode: surface.voiceMode,
    dictationMode: surface.dictationMode,
    chatPhase: chat.phase,
    chatPhaseLabel: chat.phaseLabel,
    chatIsThinking: chat.isThinking,
  });

  return { manualState, setManualState, presentation };
}
