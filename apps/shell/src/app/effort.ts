/**
 * El esfuerzo de razonamiento, como las variantes de opencode: cada modelo
 * tiene las suyas (`low`, `high`, `max`...) y el host las dice
 * (`GET /v1/reasoning/variants`, que las saca de models.dev). "Default"
 * existe siempre: no manda nada y el proveedor usa lo suyo. Un modelo que no
 * razona no tiene variantes y no muestra selector.
 */
import { effortLabel } from '@daimon/core';
import { loadFromStorage, saveToStorage } from './storage';

export const DEFAULT_VARIANT = 'default';

/** Nombre para mostrar: la misma tabla que usan los bots y el teléfono (`@daimon/core`). */
export function variantLabel(variant: string): string {
  return effortLabel(variant);
}

export const EFFORT_STORAGE_KEY = 'daimon.modelEffort';

/** Lo guardado, sólo si es un objeto: un `null` o un texto no rompen la pantalla. */
function savedVariants(): Record<string, unknown> {
  const raw = loadFromStorage<unknown>(EFFORT_STORAGE_KEY, {});
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

/** La variante elegida para ese modelo, o `null` (Default). El host valida que exista. */
export function readVariant(modelId: string | undefined): string | null {
  if (!modelId) return null;
  const value = savedVariants()[modelId];
  return typeof value === 'string' && value !== DEFAULT_VARIANT ? value : null;
}

/** La elegida si el modelo la sigue teniendo; si no, Default. */
export function readVariantFor(modelId: string, variants: readonly string[]): string {
  const saved = readVariant(modelId);
  return saved && variants.includes(saved) ? saved : DEFAULT_VARIANT;
}

export function saveVariant(modelId: string, variant: string): void {
  const next = { ...savedVariants() };
  if (variant === DEFAULT_VARIANT) delete next[modelId];
  else next[modelId] = variant;
  saveToStorage(EFFORT_STORAGE_KEY, next);
}
