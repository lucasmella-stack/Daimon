import { IconAiAgents } from "@tabler/icons-react";

interface BotsIconProps {
  size?: number;
  className?: string;
}

/**
 * El ícono de los bots en toda la app: `ai-agents` de Tabler, elegido por Lucas el 25/11/2026
 * (antes `grain`).
 * Es el mismo en el teléfono (`apps/mobile/src/components/BotsIcon.tsx`): cambiar los dos juntos.
 *
 * No es el robot de Tabler a propósito: ése fue Agentes en el Cerebro hasta el 28/11, y con el mismo dibujo
 * se confundían.
 */
export function BotsIcon({ size = 18, className }: BotsIconProps) {
  return <IconAiAgents size={size} stroke={2} className={className} aria-hidden />;
}
