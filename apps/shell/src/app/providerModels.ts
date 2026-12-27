/**
 * La lista de Nube con lo que el proveedor activo ofrece DE VERDAD.
 *
 * El catálogo (`MODEL_CATALOG`) es una tabla escrita a mano y envejece: el
 * 27/9/2026 DeepSeek ofrecía `deepseek-flash` y `deepseek-v4-pro`, y la tabla
 * listaba `deepseek-v4-flash` (ya no existe) y dos alias viejos. El host le
 * pregunta al proveedor (`GET /v1/cloud/models`) y acá se mezcla: del
 * proveedor activo quedan sólo los que su API lista, en su orden, y se suman
 * los que la tabla no conocía. Los de otros proveedores no se tocan.
 */
import type { ApiKeyConfig, ChatModelOption, ModelBrand } from './models';

export interface ProviderModelList {
  provider: string | null;
  models: string[];
  /** `provider`/`cache`: de la API; `preset`: el proveedor no contestó y es la tabla. */
  source: 'provider' | 'cache' | 'preset' | 'none';
  /** El nombre real de cada modelo, si el proveedor o models.dev lo publican. */
  names?: Record<string, string>;
  /** Los que el proveedor publica a precio cero y sirven para el agente (hoy sólo OpenRouter los dice). */
  free?: string[];
  /** La lista son los tildados de la conexión activa (16/12), no todo lo que ofrece el proveedor. */
  chosen?: boolean;
  /** Los gratis de las otras conexiones: se ofrecen siempre, sin cambiar el proveedor activo. */
  free_elsewhere?: { id: string; provider: string; connection_id: string }[];
  /** Los tildados de las otras APIs (16/12): se ofrecen siempre y contestan por su conexión. */
  chosen_elsewhere?: { id: string; provider: string; label: string; connection_id: string }[];
}

/** La marca con la que se dibuja un proveedor de nube. */
export function cloudBrand(provider: string | null | undefined): ModelBrand {
  if (provider === 'zhipu') return 'zhipu';
  if (provider === 'xiaomi') return 'xiaomi';
  if (provider === 'deepseek') return 'deepseek';
  if (provider === 'openai') return 'openai';
  if (provider === 'gemini') return 'google';
  return 'qwen';
}

/**
 * Los gratis de otras conexiones, como filas del selector. No llevan `requiredKey`: su llave
 * vive en la conexión del host, y elegir uno no cambia la nube del chat (el host lo manda
 * a su conexión por turno).
 */
function freeElsewhere(list: ProviderModelList | null, taken: ReadonlySet<string>): ChatModelOption[] {
  return (list?.free_elsewhere ?? [])
    .filter((item) => !taken.has(item.id))
    .map((item) => ({
      id: item.id,
      label: list?.names?.[item.id] ?? item.id,
      provider: 'cloud' as const,
      brand: item.provider === 'openrouter' ? ('openrouter' as const) : cloudBrand(item.provider),
      description: `Gratis en ${item.provider}. Puede entrenar con lo que le mandes.`,
      tier: 'free' as const,
      locked: false,
    }));
}

/** Los tildados de las otras APIs, como filas del selector: igual que los gratis, sin llave propia. */
function chosenElsewhere(list: ProviderModelList | null, taken: ReadonlySet<string>): ChatModelOption[] {
  return (list?.chosen_elsewhere ?? [])
    .filter((item) => !taken.has(item.id))
    .map((item) => ({
      id: item.id,
      label: list?.names?.[item.id] ?? item.id,
      provider: 'cloud' as const,
      brand: item.provider === 'openrouter' ? ('openrouter' as const) : cloudBrand(item.provider),
      description: `Tildado en ${item.label}.`,
      tier: 'standard' as const,
      locked: false,
    }));
}

/** Lo que se ofrece de las otras conexiones: sus gratis y sus tildados, sin repetir. */
function fromElsewhere(list: ProviderModelList | null, taken: ReadonlySet<string>): ChatModelOption[] {
  const free = freeElsewhere(list, taken);
  return [...free, ...chosenElsewhere(list, new Set([...taken, ...free.map((model) => model.id)]))];
}

export { FREE_GROUP } from '@daimon/core';

/** Los gratis primero, sin cambiar el orden dentro de cada mitad. */
export function freeFirst<T extends { tier?: ChatModelOption['tier'] }>(models: readonly T[]): T[] {
  return [...models.filter((model) => model.tier === 'free'), ...models.filter((model) => model.tier !== 'free')];
}

export function withProviderModels(
  catalog: ChatModelOption[],
  list: ProviderModelList | null,
  brand: ModelBrand,
  /** La key del proveedor, si es una de las de Ajustes: los nuevos la llevan como los de la tabla. */
  requiredKey?: keyof ApiKeyConfig,
): ChatModelOption[] {
  const provider = list?.provider;
  const untouched = () => {
    const extra = fromElsewhere(list, new Set(catalog.map((model) => model.id)));
    return extra.length > 0 ? [...catalog, ...extra] : catalog;
  };
  if (!list || !provider || list.models.length === 0) return untouched();
  // Sin respuesta del proveedor, la tabla sigue mandando: no se inventa ni se borra nada.
  if (list.source !== 'provider' && list.source !== 'cache') return untouched();
  const live = new Set(list.models);
  const isProviders = (model: ChatModelOption) => model.provider === 'cloud' && model.requiredKey === provider;
  const known = new Map(catalog.filter(isProviders).map((model) => [model.id, model]));
  const free = new Set(list.free ?? []);
  const listed: ChatModelOption[] = list.models.map((id) => ({
    ...(known.get(id) ?? {
      id,
      label: id,
      provider: 'cloud' as const,
      brand,
      description: `Disponible en la API de ${provider}.`,
      tier: 'standard' as const,
      requiredKey,
    }),
    ...(list.names?.[id] ? { label: list.names[id] } : {}),
    // El precio de hoy manda sobre la tabla: un gratis deja de serlo sin avisar, y al revés.
    ...(free.has(id) ? { tier: 'free' as const } : {}),
    locked: false,
  }));
  const fromProvider = free.size > 0 ? freeFirst(listed) : listed;
  // Lo del proveedor sale de su lista; el resto del catálogo queda como estaba,
  // salvo una entrada con el MISMO id que el proveedor lista: el selector no
  // puede mostrar dos filas iguales, y gana la del proveedor activo.
  const rest = catalog.filter((model) => !isProviders(model) && !live.has(model.id));
  const merged = [...rest, ...fromProvider];
  return [...merged, ...fromElsewhere(list, new Set(merged.map((model) => model.id)))];
}
