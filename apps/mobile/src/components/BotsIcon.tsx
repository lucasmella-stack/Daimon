import { IconAiAgents } from "@tabler/icons-react-native";

/**
 * El ícono de los bots en toda la app: `ai-agents` de Tabler, elegido por Lucas el 25/11/2026
 * (antes `grain`).
 * Es el mismo del escritorio (`apps/shell/src/components/icons/BotsIcon.tsx`): cambiar los dos juntos.
 */
export function BotsIcon({ size = 22, color }: { size?: number; color: string }) {
  return <IconAiAgents size={size} color={color} strokeWidth={2} />;
}
