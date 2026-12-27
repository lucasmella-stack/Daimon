import type { BubbleState } from "@daimon/core";

import type { ChatTurnPhase } from "../hooks/useChat";

export interface BubblePresentationInput {
  manualState: BubbleState;
  manualAmp: number;
  voiceState: BubbleState;
  voiceAmplitude: number;
  voiceIsListening: boolean;
  voiceMode: boolean;
  dictationMode: boolean;
  chatPhase: ChatTurnPhase;
  chatPhaseLabel: string;
  chatIsThinking: boolean;
}

export interface BubblePresentation {
  isSpeaking: boolean;
  bubbleState: BubbleState;
  visibleChatPhase: ChatTurnPhase;
  visibleChatPhaseLabel: string;
  activeAmplitude: number;
}

/**
 * Single source of truth for what the screen shows: voice activity wins over
 * chat phases. The color is the character's (see components/avatar/eyes.ts).
 */
export function deriveBubblePresentation(input: BubblePresentationInput): BubblePresentation {
  const {
    manualState,
    manualAmp,
    voiceState,
    voiceAmplitude,
    voiceIsListening,
    voiceMode,
    dictationMode,
    chatPhase,
    chatPhaseLabel,
    chatIsThinking,
  } = input;

  const isSpeaking = voiceState === "speaking";

  const bubbleState: BubbleState = isSpeaking
    ? "speaking"
    : chatIsThinking || voiceState === "thinking"
      ? "thinking"
      : voiceState !== "idle"
        ? voiceState
        : manualState;

  const visibleChatPhase: ChatTurnPhase = isSpeaking
    ? "speaking"
    : dictationMode && voiceIsListening
      ? "transcribing"
      : voiceMode && voiceIsListening && !chatIsThinking
        ? "listening"
        : chatPhase;
  const visibleChatPhaseLabel =
    visibleChatPhase === "speaking"
      ? "Hablando"
      : visibleChatPhase === "transcribing"
        ? "Transcribiendo"
        : visibleChatPhase === "listening"
          ? "Escuchando"
          : chatPhaseLabel;
  const phaseAmplitude = chatPhase === "cloud_escalating" || chatPhase === "cloud_thinking"
    ? 0.34
    : chatPhase === "quality_gate"
      ? 0.22
      : chatIsThinking
        ? 0.16
        : 0;
  const activeAmplitude = voiceState !== "idle" ? voiceAmplitude : phaseAmplitude || manualAmp;

  return { isSpeaking, bubbleState, visibleChatPhase, visibleChatPhaseLabel, activeAmplitude };
}
