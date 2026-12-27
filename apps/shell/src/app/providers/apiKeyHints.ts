import type { ApiKeyConfig } from "../models";

/** Qué proveedor parece ser una API key por su forma, y qué decirle a la persona si no coincide con el abierto. */
export interface ApiKeyPrediction {
  provider: keyof ApiKeyConfig | null;
  confidence: "high" | "medium" | "low" | "empty";
  hint: string;
}

export function predictApiKeyProvider(raw: string): ApiKeyPrediction {
  const value = raw.trim();
  if (!value) return { provider: null, confidence: "empty", hint: "Pegá una key y elegí su proveedor oficial." };
  if (/^sk-ant-/i.test(value)) return { provider: "anthropic", confidence: "high", hint: "Key de Anthropic detectada. Opus y Fable entran por OpenRouter: pegá una key de OpenRouter (sk-or-…)." };
  if (/^sk-or-/i.test(value)) return { provider: "openrouter", confidence: "high", hint: "OpenRouter detectado: sirve Anthropic, Qwen, DeepSeek y más con una sola key." };
  if (/^(AI|AIza)[A-Za-z0-9_-]{18,}/.test(value)) return { provider: "gemini", confidence: "high", hint: "Google Gemini detectado." };
  if (/^sk-proj-/i.test(value)) return { provider: "openai", confidence: "high", hint: "OpenAI project key detectada." };
  if (/^tp-[A-Za-z0-9_-]{12,}/i.test(value)) return { provider: "xiaomi", confidence: "high", hint: "Xiaomi MiMo Token Plan detectado." };
  if (/^sk-[A-Za-z0-9_-]{20,}/.test(value)) return { provider: null, confidence: "medium", hint: "Key sk genérica: confirmá DeepSeek, Xiaomi MiMo, OpenAI o DashScope." };
  if (/^[A-Za-z0-9._-]{32,}$/.test(value)) return { provider: "zhipu", confidence: "low", hint: "Formato compatible con Z.ai; confirmá el proveedor." };
  return { provider: null, confidence: "low", hint: "No pude detectarla; elegí el proveedor manualmente." };
}

export { errorText } from "../errorText";
