import type { ModelBrand } from './models';
import { API_PROVIDERS, SUBSCRIPTION_CLIS, TEAM_CLIS, type ProviderInfo } from './providers/catalog';

/** Qué proveedor del catálogo le pone el logo a cada marca de modelo. */
const BRAND_PROVIDER: Partial<Record<ModelBrand, string | ProviderInfo>> = {
  // El de Claude, no el de Claude Code: es la marca del modelo, no la del programa,
  // que sigue teniendo el suyo en su cajita de Cerebro → Modelos.
  anthropic: { id: 'claude', name: 'Claude', logo: 'claude.svg' },
  openai: 'openai',
  google: 'gemini',
  qwen: 'dashscope',
  xiaomi: 'xiaomi',
  deepseek: 'deepseek',
  zhipu: 'zhipu',
  openrouter: 'openrouter',
};

const PROVIDERS: readonly ProviderInfo[] = [...API_PROVIDERS, ...SUBSCRIPTION_CLIS, ...TEAM_CLIS];

/** El proveedor del catálogo de una marca: su logo y su nombre. */
export function brandProvider(brand: ModelBrand): ProviderInfo | undefined {
  const provider = BRAND_PROVIDER[brand];
  return typeof provider === 'string' ? PROVIDERS.find((item) => item.id === provider) : provider;
}

/** El nombre del proveedor de una marca («DeepSeek», «Z.ai / GLM»): titula su grupo en el desplegable de modelos. */
export function modelBrandName(brand: ModelBrand): string | undefined {
  return brandProvider(brand)?.name;
}

/**
 * Quién hizo cada modelo de los que trae adentro un conjunto (Daimon-O): por cómo empieza su nombre.
 * JetBrains no es un proveedor que se conecte, así que su logo vive sólo acá.
 */
const PART_MAKERS: readonly { starts: RegExp; maker: string | ProviderInfo }[] = [
  { starts: /^gemma/i, maker: 'gemini' },
  { starts: /^glm/i, maker: 'zhipu' },
  { starts: /^qwen/i, maker: 'dashscope' },
  { starts: /^mellum/i, maker: { id: 'jetbrains', name: 'JetBrains', logo: 'jetbrains.svg', mono: true } },
];

/** El autor de un modelo que viene dentro de otro («Gemma 4 E2B» → Google): su logo y su nombre. Sin autor conocido, nada. */
export function partMaker(part: string): ProviderInfo | undefined {
  const maker = PART_MAKERS.find((item) => item.starts.test(part.trim()))?.maker;
  return typeof maker === 'string' ? PROVIDERS.find((item) => item.id === maker) : maker;
}

/** Un proveedor del catálogo por su id (el `provider` de una conexión): su logo y su nombre. */
export function providerById(id: string): ProviderInfo | undefined {
  const lower = id.toLowerCase();
  // Las conexiones nombran al proveedor por la API; el catálogo, a veces por su producto.
  const wanted = BRAND_PROVIDER[lower as ModelBrand] ?? lower;
  return PROVIDERS.find((item) => item.id === wanted);
}
