import type { ApiKeyConfig } from './models';
import { fetchJson } from './http';
import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';

export interface CloudProviderSyncOptions {
  model?: string;
  baseUrl?: string;
}

export interface CloudProviderPreset {
  baseUrl: string;
  model: string;
}

type ProviderPresetMap = Partial<Record<keyof ApiKeyConfig, CloudProviderPreset>>;

/**
 * Documented OFFLINE FALLBACK of the host's _PROVIDER_PRESETS (presets.py),
 * used only when /v1/providers/presets is unreachable. The host table is the
 * single source of truth — do not extend this one independently.
 * Anthropic is intentionally absent because its native Messages API is not
 * OpenAI-compatible. Claude Code is connected through the Agent Kernel CLI.
 */
const CLOUD_PROVIDER_DEFAULTS: ProviderPresetMap = {
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.0-flash' },
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-v4-pro' },
  dashscope: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-max' },
  xiaomi: { baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5-pro' },
  zhipu: { baseUrl: 'https://api.z.ai/api/paas/v4', model: 'glm-5.2' },
};

/** Shape of one preset as served by GET /v1/providers/presets. */
interface WireProviderPreset {
  base_url?: string;
  model?: string;
}

export function normalizeProviderPresets(
  wire: Record<string, WireProviderPreset>,
): ProviderPresetMap {
  const presets: ProviderPresetMap = {};
  for (const [provider, preset] of Object.entries(wire)) {
    if (typeof preset?.base_url === 'string' && typeof preset.model === 'string') {
      presets[provider as keyof ApiKeyConfig] = { baseUrl: preset.base_url, model: preset.model };
    }
  }
  return presets;
}

/**
 * Provider presets from the host (single source of truth), falling back to
 * the local table when the host is unreachable so key sync still works.
 */
export async function fetchProviderPresets(): Promise<ProviderPresetMap> {
  try {
    return normalizeProviderPresets(
      await fetchJson<Record<string, WireProviderPreset>>(
        `${LOCAL_HOST_BASE_URL}/v1/providers/presets`,
      ),
    );
  } catch {
    return CLOUD_PROVIDER_DEFAULTS;
  }
}

/** Whether a provider can be activated on the host from just its API key. */
export function isHostSyncableProvider(provider: keyof ApiKeyConfig): boolean {
  return provider in CLOUD_PROVIDER_DEFAULTS;
}

export async function syncHostCloudProvider(
  provider: keyof ApiKeyConfig,
  apiKey: string,
  options: CloudProviderSyncOptions = {},
): Promise<void> {
  const presets = await fetchProviderPresets();
  const defaults = presets[provider] ?? CLOUD_PROVIDER_DEFAULTS[provider];
  if (!defaults) return;
  await fetchJson<unknown>(`${LOCAL_HOST_BASE_URL}/v1/cloud`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider,
      api_key: apiKey,
      base_url: options.baseUrl ?? defaults.baseUrl,
      model: options.model ?? defaults.model,
    }),
    fallbackError: 'Cloud provider sync failed',
  });
}
