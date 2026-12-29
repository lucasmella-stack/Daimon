import { Image } from "expo-image";
import { API_PROVIDERS } from "@daimon/core";
import { IconCloud, IconPlug } from "@tabler/icons-react-native";

import Svg, { Path, Rect } from "react-native-svg";

import { DEFAULT_EYES, DEFAULT_SHELL, SHELL_COLORS } from "../bots/monitors";
import { eyeGlow } from "../settings/eyeStyleStore";
import { colors, ICON_STROKE } from "../theme";

/**
 * El logo de cada proveedor, los mismos archivos que usa el escritorio (`apps/shell/public/providers`,
 * catálogo en `apps/shell/src/app/providers/catalog.ts`). Metro necesita cada `require` escrito
 * entero. `mono`: logos de un solo tono por marca, que se pintan con el color del texto. `onLight`:
 * el archivo para los temas claros, si el logo es blanco o muy claro.
 */
const KIMI = {
  source: require("../../../shell/public/providers/moonshot.svg"),
  onLight: require("../../../shell/public/providers/moonshot-light.svg"),
};
const LOGOS: Record<string, { source: number; onLight?: number; mono?: boolean }> = {
  deepseek: { source: require("../../../shell/public/providers/deepseek.svg") },
  zhipu: { source: require("../../../shell/public/providers/zhipu.svg") },
  xiaomi: { source: require("../../../shell/public/providers/xiaomi.svg"), mono: true },
  dashscope: { source: require("../../../shell/public/providers/dashscope.svg") },
  qwen: { source: require("../../../shell/public/providers/dashscope.svg") },
  openai: { source: require("../../../shell/public/providers/openai.svg"), mono: true },
  gemini: { source: require("../../../shell/public/providers/gemini.svg") },
  google: { source: require("../../../shell/public/providers/gemini.svg") },
  anthropic: { source: require("../../../shell/public/providers/claude-code.svg") },
  openrouter: { source: require("../../../shell/public/providers/openrouter.svg"), mono: true },
  mistral: { source: require("../../../shell/public/providers/mistral.svg") },
  groq: { source: require("../../../shell/public/providers/groq.svg"), mono: true },
  xai: { source: require("../../../shell/public/providers/xai.svg"), mono: true },
  together: { source: require("../../../shell/public/providers/together.svg") },
  fireworks: { source: require("../../../shell/public/providers/fireworks.svg") },
  cerebras: { source: require("../../../shell/public/providers/cerebras.svg") },
  moonshot: KIMI,
  "kimi-code": KIMI,
  nvidia: {
    source: require("../../../shell/public/providers/nvidia.svg"),
    onLight: require("../../../shell/public/providers/nvidia-light.svg"),
  },
  siliconflow: { source: require("../../../shell/public/providers/siliconflow.svg") },
  huggingface: { source: require("../../../shell/public/providers/huggingface.svg") },
  deepinfra: { source: require("../../../shell/public/providers/deepinfra.svg") },
  // Los CLIs por suscripción (`SUBSCRIPTION_CLIS` del core), con el logo de su marca.
  "claude-code": { source: require("../../../shell/public/providers/claude-code.svg") },
  codex: { source: require("../../../shell/public/providers/codex.svg") },
  opencode: { source: require("../../../shell/public/providers/opencode.svg"), mono: true },
  "opencode-qwen": { source: require("../../../shell/public/providers/opencode.svg"), mono: true },
  antigravity: { source: require("../../../shell/public/providers/gemini.svg") },
  "qwen-code": { source: require("../../../shell/public/providers/dashscope.svg") },
};

/** El nombre de cada proveedor, el del catálogo (`API_PROVIDERS` del core): titula su grupo en el desplegable. */
const ALIASES: Record<string, string> = { qwen: "dashscope", google: "gemini" };

export function providerName(provider: string): string {
  const id = provider.toLowerCase();
  if (id === "anthropic") return "Anthropic";
  return API_PROVIDERS.find((item) => item.id === (ALIASES[id] ?? id))?.name ?? provider;
}

/**
 * El ícono de un modelo en el selector, como en el escritorio (`ModelBrandIcon`): el local es Daimon-O
 * y lleva el monitor de Daimon; uno de la nube, el logo de su proveedor (una nube si no se conoce).
 */
export function ModelLogo({ provider, size = 15 }: { provider: string | null; size?: number }) {
  if (provider === null) return <DaimonMonitorIcon size={size + 1} />;
  const logo = LOGOS[provider.toLowerCase()];
  // El proveedor personalizado no tiene marca: un enchufe, como en el escritorio.
  if (!logo && provider === "custom") return <IconPlug size={size} color={colors.inkMuted} strokeWidth={ICON_STROKE} />;
  if (!logo) return <IconCloud size={size} color={colors.inkMuted} strokeWidth={ICON_STROKE} />;
  return (
    <Image
      source={(colors.light && logo.onLight) || logo.source}
      style={{ width: size, height: size }}
      contentFit="contain"
      tintColor={logo.mono ? colors.ink : undefined}
      accessibilityIgnoresInvertColors
    />
  );
}

/**
 * Daimon-O en el desplegable: el monitor plano, el mismo dibujo que el ícono de la app y que
 * `ModelBrandIcon` del escritorio (carcasa crema, vidrio negro, los dos ojos, la ranura y el botón
 * calados). Antes iba la foto del monitor 3D, que a 16 px no se leía.
 */
export function DaimonMonitorIcon({ size }: { size: number }) {
  const shell = SHELL_COLORS.find((color) => color.id === DEFAULT_SHELL)?.swatch ?? "#cdbfa9";
  const eye = eyeGlow(DEFAULT_EYES);
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        fill={shell}
        fillRule="evenodd"
        d={
          "M6.3 1.5H17.7A3.8 3.8 0 0 1 21.5 5.3V18.7A3.8 3.8 0 0 1 17.7 22.5H6.3A3.8 3.8 0 0 1 2.5 18.7V5.3A3.8 3.8 0 0 1 6.3 1.5Z" +
          "M7 3.6H17A2.4 2.4 0 0 1 19.4 6V12.6A2.4 2.4 0 0 1 17 15H7A2.4 2.4 0 0 1 4.6 12.6V6A2.4 2.4 0 0 1 7 3.6Z" +
          "M6.95 17.7H14.05A.75 .75 0 0 1 14.8 18.45A.75 .75 0 0 1 14.05 19.2H6.95A.75 .75 0 0 1 6.2 18.45A.75 .75 0 0 1 6.95 17.7Z" +
          "M16.6 18.45A1.2 1.2 0 1 0 19 18.45A1.2 1.2 0 1 0 16.6 18.45Z"
        }
      />
      <Rect fill="#141416" x={4.6} y={3.6} width={14.8} height={11.4} rx={2.4} />
      <Rect fill={eye} x={9.1} y={6.9} width={1.9} height={4.8} rx={0.95} />
      <Rect fill={eye} x={13} y={6.9} width={1.9} height={4.8} rx={0.95} />
    </Svg>
  );
}
