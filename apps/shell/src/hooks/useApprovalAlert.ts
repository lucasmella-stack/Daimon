import { useEffect, useRef } from "react";
import { getCurrentWindow, UserAttentionType } from "@tauri-apps/api/window";

import { isTauriRuntime } from "../app/embeddedBrowser";
import { logger } from "../app/logger";

/**
 * Cuando aparece un permiso pendiente, suena y, si la ventana no está al frente, la app pide
 * atención (en GNOME, «Daimon está listo»). Antes el permiso llegaba en silencio y una tarea podía
 * quedar frenada esperándote sin que lo supieras (experimento del 16/11).
 */
export function useApprovalAlert(approvals: readonly { id: string }[]): void {
  const seen = useRef(new Set<string>());
  useEffect(() => {
    const fresh = approvals.filter((approval) => !seen.current.has(approval.id));
    for (const approval of approvals) seen.current.add(approval.id);
    if (fresh.length === 0) return;
    playChime();
    if (document.hidden || !document.hasFocus()) void requestAttention();
  }, [approvals]);
}

function playChime(): void {
  const AudioContextClass = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextClass) return;
  try {
    const context = new AudioContextClass();
    const gain = context.createGain();
    gain.gain.value = 0.08;
    gain.connect(context.destination);
    // Dos notas cortas, hacia arriba: «te necesito», no una alarma.
    [660, 880].forEach((frequency, index) => {
      const tone = context.createOscillator();
      tone.type = "sine";
      tone.frequency.value = frequency;
      tone.connect(gain);
      const at = context.currentTime + index * 0.14;
      tone.start(at);
      tone.stop(at + 0.12);
    });
    window.setTimeout(() => void context.close(), 600);
  } catch (error) {
    logger.warn("No se pudo sonar el aviso del permiso:", error);
  }
}

async function requestAttention(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().requestUserAttention(UserAttentionType.Informational);
  } catch (error) {
    logger.warn("No se pudo pedir atención a la ventana:", error);
  }
}
