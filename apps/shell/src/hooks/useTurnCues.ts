import { useEffect, useRef } from "react";

import { playTurnCue } from "../app/sound";
import type { ChatTurnPhase } from "./useChat";

/**
 * Audible feedback for the turn lifecycle; the ref dedupes repeated renders
 * so each phase transition only chimes once.
 */
export function useTurnCues(phase: ChatTurnPhase): void {
  const lastAudiblePhaseRef = useRef<ChatTurnPhase | null>(null);

  useEffect(() => {
    if (lastAudiblePhaseRef.current === phase) return;
    lastAudiblePhaseRef.current = phase;
    if (phase === "routing") playTurnCue("received");
    if (phase === "cloud_escalating") playTurnCue("cloud");
    if (phase === "complete") playTurnCue("complete");
    if (phase === "error") playTurnCue("error");
  }, [phase]);
}
