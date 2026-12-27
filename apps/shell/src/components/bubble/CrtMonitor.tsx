import type { BubbleState } from "@daimon/core";
import { useEyeStyleSetting, useShellColorSetting } from "../../hooks/useEyeStyleSetting";
import { MonitorAvatar } from "../avatar/MonitorAvatar.js";

interface CrtMonitorProps {
  state: BubbleState;
  amplitude?: number;
  size?: number;
  /** Gira hacia el cursor. */
  follow?: boolean;
  /** Hacia dónde mirar fuera de la ventana (ver `MonitorAvatar`). */
  lookAt?: { x: number; y: number } | null;
  className?: string;
}

/**
 * La mascota de las pantallitas (voz avanzada, burbuja, dock, pantallita del
 * escritorio): el monitor de daimon con el personaje y la carcasa elegidos en Ajustes, que lee
 * de los ajustes compartidos (también desde la otra ventana).
 */
export function CrtMonitor({ state, amplitude = 0, size, follow = false, lookAt = null, className }: CrtMonitorProps) {
  const eyeStyle = useEyeStyleSetting();
  const shellColor = useShellColorSetting();
  return (
    <MonitorAvatar
      eyeStyle={eyeStyle}
      shellColor={shellColor}
      state={state}
      amplitude={amplitude}
      follow={follow}
      lookAt={lookAt}
      size={size}
      className={className}
    />
  );
}
