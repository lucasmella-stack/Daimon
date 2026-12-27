import { DAIMON_O, localModelName } from '@daimon/core';

/** API keys per provider. Stored locally; supported providers can sync to the host. */
export interface ApiKeyConfig {
  openrouter?: string;
  anthropic?: string;
  openai?: string;
  gemini?: string;
  dashscope?: string;
  deepseek?: string;
  xiaomi?: string;
  zhipu?: string;
}

/** Where a chat model runs. */
export type ModelProvider = 'local' | 'cloud';

/** Brand identifier for provider-specific logos. */
export type ModelBrand =
  | 'qwen'
  | 'xiaomi'
  | 'anthropic'
  | 'openai'
  | 'google'
  | 'deepseek'
  | 'zhipu'
  | 'openrouter'
  | 'daimon';

export interface ChatModelOption {
  id: string;
  label: string;
  provider: ModelProvider;
  brand: ModelBrand;
  /** Locked models render with a padlock and can't be selected yet. */
  locked: boolean;
  description: string;
  /** Max context tokens (display only). */
  contextWindow?: number;
  /** Pricing tier hint: free | budget | standard | premium. */
  tier?: 'free' | 'budget' | 'standard' | 'premium';
  /** Which API key unlocks this model. undefined = always available (local). */
  requiredKey?: keyof ApiKeyConfig;
  /**
   * Local, cuando `label` nombra también al que programa: sólo el que charla. Lo usa quien dice
   * «respondió …» (Proyectos), donde el modelo de código no contesta.
   */
  chatLabel?: string;
  /** Local only: who serves it. Only one of the two holds a model in memory at a time. */
  engine?: 'llama-server' | 'ollama';
  /** Local only: whether it sees images (from the provider, not guessed). */
  vision?: boolean;
}

/** El alias que sirve llama-server por defecto (Gemma 4 E4B desde el 16/10/2026). Debe
 *  coincidir con `--alias` de scripts/start-llm.sh y con DEFAULT_LLAMA_MODEL en
 *  services/host/daimon_host/backends/llama_server.py. */
export const DEFAULT_LOCAL_MODEL_ID = 'gemma4-e4b';
/**
 * Cómo se llama el modelo local hasta que el host dice cuál sirve. Antes era
 * 'Qwen3-VL 30B (D-kernel)' fijo, y con Gemma caída el selector mostraba Qwen (29/10).
 */
export const LOCAL_MODEL_LABEL = 'Modelo local';

// Daimon-O y los nombres de los modelos locales viven en el core: el teléfono los muestra igual.
export { DAIMON_O, localModelName };

/** Una parte del modelo local, según el host (`parts` de `GET /v1/local-models`). */
export interface LocalModelPart {
  role: string;
  alias: string;
  /** El modelo que ocupa ese lugar, leído del archivo que el servidor tiene cargado. */
  name: string;
}

/** Qué hace cada parte, por su papel. Uno que la app no conoce no se nombra. */
const PART_JOBS: Record<string, string> = {
  chat: 'conversa',
  ocr: 'lee el texto de las capturas',
  describe: 'describe imágenes',
  code: 'programa en Work y en el Editor',
};

function listed(items: string[]): string {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} y ${items[items.length - 1]}`;
}

/**
 * Lo que hace cada modelo de Daimon-O, con los nombres que dio el host. Antes estaba escrito a
 * mano («Gemma 4 E2B conversa, GLM-OCR lee…») y mentía si el núcleo corría con otros (21/11).
 * Sin partes (un host que no las informa) se dice qué hace, sin nombrar a nadie.
 */
function daimonOParts(parts: LocalModelPart[], coder: string | null): string {
  const known = parts.filter((part) => PART_JOBS[part.role]);
  if (known.length === 0) {
    const nucleus = 'Un modelo conversa, otro lee el texto de las capturas y otro describe imágenes';
    return coder ? `${nucleus}; ${coder} programa en Work y en el Editor` : nucleus;
  }
  const nucleus = known.filter((part) => part.role !== 'code').map((part) => `${part.name} ${PART_JOBS[part.role]}`);
  const code = known.filter((part) => part.role === 'code').map((part) => `${part.name} ${PART_JOBS[part.role]}`);
  return [listed(nucleus), ...code].filter(Boolean).join('; ');
}

/** De qué marca es cada modelo local, por su alias; el nombre sale del core (`localModelName`). */
const LOCAL_MODEL_BRANDS: Record<string, ModelBrand> = {
  'qwen3-vl-30b': 'qwen',
  'gemma4-e4b': 'google',
};

/**
 * Cómo se muestra el modelo local que está sirviendo el host: el modelo, con Daimon
 * encima (su kernel, los módulos del Cerebro y el auxiliar local). Uno que no está en
 * la tabla se muestra por su alias: mejor un nombre feo que uno equivocado.
 */
export function servedLocalModel(alias: string): { name: string; label: string; brand: ModelBrand } {
  const name = localModelName(alias);
  // Daimon-O ya es Daimon: «Daimon-O + Daimon» no dice nada.
  return { name, label: alias === DAIMON_O.alias ? name : `${name} + Daimon`, brand: LOCAL_MODEL_BRANDS[alias] ?? 'daimon' };
}

/** El modelo local que el host tiene configurado pero no le contesta: se nombra el real, no uno fijo. */
export function silentLocalModel(alias: string): { name: string; label: string; brand: ModelBrand } {
  const { name, brand } = servedLocalModel(alias);
  return { name, label: `${name} · no responde`, brand };
}
/** Lo que el host dice de cada modelo Local (`GET /v1/local-models`). */
export interface LocalModelInfo {
  id: string;
  label: string;
  provider: 'llama-server' | 'ollama';
  active: boolean;
  loaded: boolean;
  vision: boolean | null;
  context: number | null;
  size_bytes: number | null;
  size_vram_bytes: number | null;
  family: string | null;
}

function ollamaBrand(family: string | null): ModelBrand {
  const f = (family ?? '').toLowerCase();
  if (f.startsWith('gemma')) return 'google';
  if (f.startsWith('qwen')) return 'qwen';
  if (f.startsWith('deepseek')) return 'deepseek';
  return 'daimon';
}

/**
 * El selector Local a partir de lo que dice el host: el modelo de llama-server y los
 * de Ollama. Elegir uno del otro proveedor es un cambio (descarga uno y carga el
 * otro: nunca los dos en memoria), así que la descripción dice cuál está cargado.
 *
 * `codeModel` es el que programa en Work y el Editor (`code_model` del host). Si es otro,
 * el activo se nombra con los dos: antes decía «daimon-charla + Daimon» y el código lo
 * escribía Mellum (16/11, hallazgo #17). `parts` es quién hace qué dentro de Daimon-O, según el host.
 */
export function localCatalogEntries(
  models: LocalModelInfo[],
  change: { state: string; to: string | null; reason: string | null } | null,
  codeModel: string | null = null,
  parts: LocalModelPart[] = [],
): ChatModelOption[] {
  const switchingTo = change?.state === 'switching' ? change.to : null;
  const failed = change?.state === 'failed' ? change : null;
  return models.map((m) => {
    const llama = m.provider === 'llama-server';
    const known = llama ? servedLocalModel(m.label) : null;
    const name = known?.name ?? m.label;
    const engine = llama ? 'llama-server' : 'Ollama';
    const onCpu = m.loaded && m.size_bytes && m.size_vram_bytes !== null && m.size_vram_bytes < m.size_bytes;
    const state = switchingTo === m.id
      ? 'cargando…'
      : failed?.to === m.id
        ? `no cargó: ${failed.reason ?? 'sin motivo'}`
      : m.active
        ? (onCpu ? 'activo, parte en CPU' : 'activo')
        : `al elegirlo se descarga el modelo activo`;
    const coderAlias = m.active && codeModel && codeModel !== m.label ? codeModel : null;
    const coder = coderAlias ? servedLocalModel(coderAlias).name : null;
    const daimonO = llama && m.label === DAIMON_O.alias;
    // Mellum es una de las partes de Daimon-O: no se nombra aparte.
    const coderInName = coder !== null && !(daimonO && coderAlias === DAIMON_O.coder);
    const alone = known?.label ?? `${name} + Daimon`;
    return {
      id: m.id,
      label: coderInName ? `${name} y ${coder}` : m.active ? alone : `${name} · ${engine}`,
      ...(coder ? { chatLabel: alone } : {}),
      provider: 'local' as const,
      brand: known?.brand ?? ollamaBrand(m.family),
      locked: false,
      description: daimonO
        ? `${daimonOParts(parts, coder)}. Servido por ${engine}; ${state}.`
        : (coder ? `${name} charla; ${coder} programa en Work y en el Editor. ` : '') +
          `${name} servido por ${engine}${m.vision ? ', ve imágenes' : ''}; ${state}.`,
      contextWindow: m.context ?? undefined,
      tier: 'free' as const,
      engine: m.provider,
      vision: m.vision ?? undefined,
    };
  });
}

/** Ids de la etapa anterior: archivados en HF. Se conocen sólo para migrar settings guardadas. */
export const ARCHIVED_LOCAL_MODEL_IDS: readonly string[] = [
  'daimon-r',
  'daimon-x',
  'qwen2.5-coder-1.5b-instruct',
  'qwen2.5-coder-3b-instruct',
  'hybrid-auto',
];
export const DEFAULT_CLOUD_MODEL_ID = 'mimo-v2.5-pro';
export const DEFAULT_ZAI_MODEL_ID = 'glm-5.2';

/**
 * The switchable model roster: what the stack serves today plus the cloud
 * tiers that unlock when the user brings an API key.
 *
 * IDs MUST match the `model_name` in services/host/litellm/config.yaml
 * for cloud models, or the llama-server alias for local models.
 */
export const MODEL_CATALOG: ChatModelOption[] = [
  // ── Local — el que sirve llama-server, con el kernel residente ──────────
  // Un solo modelo local: el que llama-server tiene cargado. Los fine-tunes
  // propios (daimon-r, daimon-x) quedaron archivados en Hugging Face (ya no están
  // en el catálogo de descarga); no se ofrecen acá porque elegirlos no
  // cambia qué modelo responde (llama.cpp sirve el GGUF cargado).
  {
    id: DEFAULT_LOCAL_MODEL_ID,
    label: LOCAL_MODEL_LABEL,
    provider: 'local',
    brand: 'daimon',
    locked: false,
    description: 'El modelo que tenga cargado llama-server, con el kernel de Daimon y los módulos del Cerebro.',
    contextWindow: 16_384,
    tier: 'free',
  },

  // ── Cloud — Anthropic ─────────────────────────────────────────────────
  {
    id: 'daimon-cloud',
    label: 'Claude Sonnet',
    provider: 'cloud',
    brand: 'anthropic',
    locked: true,
    description: 'El mejor balance calidad/precio. Ideal para coding y razonamiento.',
    contextWindow: 200_000,
    tier: 'standard',
    requiredKey: 'anthropic',
  },
  {
    id: 'claude-haiku',
    label: 'Claude Haiku',
    provider: 'cloud',
    brand: 'anthropic',
    locked: true,
    description: 'Rápido y barato. Perfecto para tareas simples y respuestas cortas.',
    contextWindow: 200_000,
    tier: 'budget',
    requiredKey: 'anthropic',
  },

  // ── Cloud — OpenAI ────────────────────────────────────────────────────
  {
    id: 'gpt-4o',
    label: 'GPT-4o',
    provider: 'cloud',
    brand: 'openai',
    locked: true,
    description: 'Multimodal de OpenAI. Fuerte en análisis y generación de texto.',
    contextWindow: 128_000,
    tier: 'standard',
    requiredKey: 'openai',
  },
  {
    id: 'gpt-4o-mini',
    label: 'GPT-4o Mini',
    provider: 'cloud',
    brand: 'openai',
    locked: true,
    description: 'Versión económica de GPT-4o. Rápido para tareas rutinarias.',
    contextWindow: 128_000,
    tier: 'budget',
    requiredKey: 'openai',
  },

  // ── Cloud — Google ────────────────────────────────────────────────────
  {
    id: 'gemini-pro',
    label: 'Gemini Flash',
    provider: 'cloud',
    brand: 'google',
    locked: true,
    description: 'Gemini 2.0 Flash. Rápido y con buena ventana de contexto.',
    contextWindow: 1_000_000,
    tier: 'budget',
    requiredKey: 'gemini',
  },

  // ── Cloud — Qwen (DashScope) ──────────────────────────────────────────
  {
    id: 'qwen-max',
    label: 'Qwen Max',
    provider: 'cloud',
    brand: 'qwen',
    locked: true,
    description: 'El Qwen más capaz vía DashScope. Excelente en chino y código.',
    contextWindow: 32_000,
    tier: 'standard',
    requiredKey: 'dashscope',
  },
  {
    id: 'qwen-plus',
    label: 'Qwen Plus',
    provider: 'cloud',
    brand: 'qwen',
    locked: true,
    description: 'Balance entre calidad y costo para tareas generales.',
    contextWindow: 131_072,
    tier: 'budget',
    requiredKey: 'dashscope',
  },
  {
    id: 'qwen-turbo',
    label: 'Qwen Turbo',
    provider: 'cloud',
    brand: 'qwen',
    locked: true,
    description: 'El más rápido y barato de la familia Qwen.',
    contextWindow: 131_072,
    tier: 'budget',
    requiredKey: 'dashscope',
  },

  // ── Cloud — DeepSeek ──────────────────────────────────────────────────
  {
    id: 'deepseek-chat',
    label: 'DeepSeek Chat',
    provider: 'cloud',
    brand: 'deepseek',
    locked: true,
    description: 'DeepSeek V3. Muy fuerte en coding y razonamiento.',
    contextWindow: 64_000,
    tier: 'budget',
    requiredKey: 'deepseek',
  },
  {
    id: 'deepseek-coder',
    label: 'DeepSeek Coder',
    provider: 'cloud',
    brand: 'deepseek',
    locked: true,
    description: 'Especializado en código. Competitivo con Claude en programación.',
    contextWindow: 64_000,
    tier: 'budget',
    requiredKey: 'deepseek',
  },

  // ── Cloud — Xiaomi MiMo ────────────────────────────────────────────────
  {
    id: 'mimo-v2.5-pro',
    label: 'MiMo 2.5 Pro',
    provider: 'cloud',
    brand: 'xiaomi',
    locked: true,
    description: 'Xiaomi MiMo flagship para agentes largos, coding y uso híbrido.',
    contextWindow: 1_000_000,
    tier: 'standard',
    requiredKey: 'xiaomi',
  },
  {
    id: 'mimo-v2.5',
    label: 'MiMo 2.5',
    provider: 'cloud',
    brand: 'xiaomi',
    locked: true,
    description: 'MiMo V2.5 base. Opción rápida para tareas generales en nube.',
    contextWindow: 1_000_000,
    tier: 'budget',
    requiredKey: 'xiaomi',
  },

  // ── Cloud — Z.ai / GLM ───────────────────────────────────────────────
  {
    id: DEFAULT_ZAI_MODEL_ID,
    label: 'GLM-5.2',
    provider: 'cloud',
    brand: 'zhipu',
    locked: true,
    description: 'Modelo flagship de Z.ai para tareas largas de ingeniería y agentes.',
    contextWindow: 1_000_000,
    tier: 'premium',
    requiredKey: 'zhipu',
  },
  {
    id: 'glm-5.1',
    label: 'GLM-5.1',
    provider: 'cloud',
    brand: 'zhipu',
    locked: true,
    description: 'Modelo fuerte de Z.ai para tareas complejas generales y coding.',
    contextWindow: 1_000_000,
    tier: 'standard',
    requiredKey: 'zhipu',
  },
  {
    id: 'glm-5',
    label: 'GLM-5',
    provider: 'cloud',
    brand: 'zhipu',
    locked: true,
    description: 'Serie GLM-5 para agentes, tool use y razonamiento.',
    contextWindow: 1_000_000,
    tier: 'standard',
    requiredKey: 'zhipu',
  },
  {
    id: 'glm-5-turbo',
    label: 'GLM-5 Turbo',
    provider: 'cloud',
    brand: 'zhipu',
    locked: true,
    description: 'Variante GLM-5 optimizada para velocidad y costo.',
    contextWindow: 1_000_000,
    tier: 'budget',
    requiredKey: 'zhipu',
  },
  {
    id: 'glm-4.7',
    label: 'GLM-4.7',
    provider: 'cloud',
    brand: 'zhipu',
    locked: true,
    description: 'Z.ai GLM-4.7: programación y razonamiento multi-paso estables.',
    contextWindow: 200_000,
    tier: 'standard',
    requiredKey: 'zhipu',
  },
  {
    id: 'glm-4.7-flashx',
    label: 'GLM-4.7 FlashX',
    provider: 'cloud',
    brand: 'zhipu',
    locked: true,
    description: 'GLM-4.7 rápido para iteración y tareas de menor costo.',
    contextWindow: 200_000,
    tier: 'budget',
    requiredKey: 'zhipu',
  },
  {
    id: 'glm-4.7-flash',
    label: 'GLM-4.7 Flash',
    provider: 'cloud',
    brand: 'zhipu',
    locked: true,
    description: 'GLM-4.7 Flash para respuestas rápidas y uso frecuente.',
    contextWindow: 200_000,
    tier: 'budget',
    requiredKey: 'zhipu',
  },
  {
    id: 'glm-4.6',
    label: 'GLM-4.6',
    provider: 'cloud',
    brand: 'zhipu',
    locked: true,
    description: 'GLM-4.6 con mejoras en coding, contexto largo y agentes.',
    contextWindow: 200_000,
    tier: 'standard',
    requiredKey: 'zhipu',
  },
  {
    id: 'glm-4-flash',
    label: 'GLM-4 Flash',
    provider: 'cloud',
    brand: 'zhipu',
    locked: true,
    description: 'GLM-4 Flash gratuito de ZhipuAI. Bueno para tareas generales.',
    contextWindow: 128_000,
    tier: 'free',
    requiredKey: 'zhipu',
  },
  {
    id: 'glm-4',
    label: 'GLM-4',
    provider: 'cloud',
    brand: 'zhipu',
    locked: true,
    description: 'GLM-4 completo. Fuerte en razonamiento y chino.',
    contextWindow: 128_000,
    tier: 'standard',
    requiredKey: 'zhipu',
  },
  {
    id: 'glm-4.5',
    label: 'GLM-4.5',
    provider: 'cloud',
    brand: 'zhipu',
    locked: true,
    description: 'GLM-4.5 reasoning MoE para agentes y desarrollo.',
    contextWindow: 128_000,
    tier: 'standard',
    requiredKey: 'zhipu',
  },
  {
    id: 'glm-4.5-air',
    label: 'GLM-4.5 Air',
    provider: 'cloud',
    brand: 'zhipu',
    locked: true,
    description: 'GLM-4.5 Air: variante liviana con buen balance costo/calidad.',
    contextWindow: 128_000,
    tier: 'budget',
    requiredKey: 'zhipu',
  },
  {
    id: 'glm-4.5-x',
    label: 'GLM-4.5 X',
    provider: 'cloud',
    brand: 'zhipu',
    locked: true,
    description: 'GLM-4.5 X: variante rápida de alto rendimiento.',
    contextWindow: 128_000,
    tier: 'standard',
    requiredKey: 'zhipu',
  },
  {
    id: 'glm-4.5-airx',
    label: 'GLM-4.5 AirX',
    provider: 'cloud',
    brand: 'zhipu',
    locked: true,
    description: 'GLM-4.5 AirX: liviano, fuerte y de respuesta rápida.',
    contextWindow: 128_000,
    tier: 'budget',
    requiredKey: 'zhipu',
  },
  {
    id: 'glm-4.5-flash',
    label: 'GLM-4.5 Flash',
    provider: 'cloud',
    brand: 'zhipu',
    locked: true,
    description: 'GLM-4.5 Flash para uso económico y rápido.',
    contextWindow: 128_000,
    tier: 'budget',
    requiredKey: 'zhipu',
  },

];

/**
 * Returns the catalog with models unlocked based on the user's configured API keys.
 * Local models are always unlocked. Cloud models unlock when their requiredKey is set.
 */
export function catalogWithKeys(
  defaultId: string,
  apiKeys: ApiKeyConfig,
): ChatModelOption[] {
  const keyMatchesProvider = (key: keyof ApiKeyConfig, value: string): boolean => {
    switch (key) {
      case 'openrouter':
        return /^sk-or-/i.test(value);
      case 'anthropic':
        return /^sk-ant-/i.test(value);
      case 'openai':
        return /^sk-(proj|svcacct)-/i.test(value);
      case 'gemini':
        return /^(AI|AIza)[A-Za-z0-9_-]{18,}/.test(value);
      case 'xiaomi':
        return /^(sk|tp)-[A-Za-z0-9_-]{12,}/i.test(value);
      default:
        return value.length > 0;
    }
  };

  const hasKey = (key?: keyof ApiKeyConfig): boolean => {
    if (!key) return true;
    const val = apiKeys[key]?.trim();
    return !!val && keyMatchesProvider(key, val);
  };

  const catalog = MODEL_CATALOG.map((m) => {
    if (m.provider === 'local') return m;
    const unlocked = hasKey(m.requiredKey);
    return { ...m, locked: !unlocked };
  });

  // Ensure the env default is in the catalog
  if (catalog.some((m) => m.id === defaultId)) return catalog;
  return [
    {
      id: defaultId,
      label: defaultId,
      provider: 'local' as const,
      brand: 'qwen' as const,
      locked: false,
      description: 'Modelo configurado por el stack local.',
      tier: 'free' as const,
    },
    ...catalog,
  ];
}

/** Stored selection wins only if it still exists and is unlocked; else the fallback. */
export function resolveSelectableModel(
  catalog: ChatModelOption[],
  storedId: string | undefined,
  fallbackId: string,
): string {
  const stored = storedId ? catalog.find((m) => m.id === storedId) : undefined;
  return stored && !stored.locked ? stored.id : fallbackId;
}

/** Models the user can actually use right now for a provider. */
export function availableModelsForProvider(
  catalog: ChatModelOption[],
  provider: ModelProvider,
): ChatModelOption[] {
  return catalog.filter((m) => m.provider === provider && !m.locked);
}

/** Provider for a model id, if the catalog knows it. */
export function modelProviderById(
  catalog: ChatModelOption[],
  id: string | undefined,
): ModelProvider | undefined {
  if (!id) return undefined;
  return catalog.find((m) => m.id === id)?.provider;
}

/** Resolve a stored model constrained to a single provider. */
export function resolveProviderModel(
  catalog: ChatModelOption[],
  storedId: string | undefined,
  fallbackId: string,
  provider: ModelProvider,
): string {
  const available = availableModelsForProvider(catalog, provider);
  const stored = storedId ? available.find((m) => m.id === storedId) : undefined;
  if (stored) return stored.id;
  const fallback = available.find((m) => m.id === fallbackId);
  return fallback?.id ?? available[0]?.id ?? fallbackId;
}

/** Human label for a model id; falls back to the raw id. */
export function modelLabel(catalog: ChatModelOption[], id: string): string {
  return catalog.find((m) => m.id === id)?.label ?? id;
}

/** Full model option by id. */
export function modelById(catalog: ChatModelOption[], id: string): ChatModelOption | undefined {
  return catalog.find((m) => m.id === id);
}

/** Models the user can actually use right now. */
export function availableModels(catalog: ChatModelOption[]): ChatModelOption[] {
  return catalog.filter((m) => !m.locked);
}

/** Count how many cloud models are unlocked. */
export function unlockedCloudCount(catalog: ChatModelOption[]): number {
  return catalog.filter((m) => m.provider === 'cloud' && !m.locked).length;
}

/** Count models that can be unlocked by adding credentials or connectors. */
export function lockedModelCount(catalog: ChatModelOption[]): number {
  return catalog.filter((m) => m.locked).length;
}
