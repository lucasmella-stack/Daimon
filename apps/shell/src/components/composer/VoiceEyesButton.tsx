import { useEffect, useRef } from "react";
import type { BubbleState } from "@daimon/core";

import { CrtEyes } from "../bubble/CrtEyes.js";

/**
 * Cuánto tarda en hacer caso después de aparecer. Ocupa el mismo lugar que «Detener»: cuando la
 * respuesta termina o se frena, aparece justo debajo del dedo, y un clic que llegaba un instante
 * tarde (o el segundo de un doble clic) prendía la voz y abría el chat avanzado.
 */
export const ARMADO_MS = 600;

/**
 * La cara de Daimon en el lugar de Enviar cuando la caja está vacía: un clic
 * entra o sale del modo voz. La comparten el chat y Proyectos para que el
 * botón sea el mismo en las dos cajas.
 */
export function VoiceEyesButton({
  voiceMode,
  onToggleVoice,
  onStopSpeaking,
  bubbleState,
  bubbleAmplitude,
}: {
  voiceMode: boolean;
  onToggleVoice: () => void;
  /** Mientras Daimon habla, los ojos forman el cuadrado de stop: tocarlos lo calla y cierra la voz. */
  onStopSpeaking?: () => void;
  bubbleState: BubbleState;
  bubbleAmplitude: number;
}) {
  const stopping = Boolean(onStopSpeaking) && voiceMode && bubbleState === "speaking";
  const label = stopping ? "Cortar a Daimon" : voiceMode ? "Desactivar voz" : "Activar voz";
  const armado = useRef(false);
  const espera = useRef(0);
  const armar = () => {
    armado.current = false;
    window.clearTimeout(espera.current);
    espera.current = window.setTimeout(() => {
      armado.current = true;
    }, ARMADO_MS);
  };
  useEffect(() => {
    armar();
    return () => window.clearTimeout(espera.current);
  }, []);
  return (
    <button
      type="button"
      onClick={() => {
        // Cortarlo no espera: el armado cuida que no se prenda la voz sin querer.
        if (stopping) onStopSpeaking?.();
        else if (armado.current) onToggleVoice();
        else return;
        // Cerrada la voz, los ojos quedan bajo el dedo: el segundo clic la volvía a prender.
        if (voiceMode) armar();
      }}
      aria-pressed={voiceMode}
      // Prendida se tiene que notar de lejos: aro lleno y brillo; apagada, la cara quieta y sin aro.
      className={`press flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] outline-none transition hover:scale-105 ${voiceMode ? "ring-2 ring-(--color-crt-eye) shadow-[0_0_12px_var(--color-crt-eye-glow)]" : "opacity-80 hover:opacity-100"}`}
      title={label}
      aria-label={label}
    >
      <CrtEyes state={bubbleState} amplitude={bubbleAmplitude} size={30} stop={stopping} className="border border-white/40" />
    </button>
  );
}
