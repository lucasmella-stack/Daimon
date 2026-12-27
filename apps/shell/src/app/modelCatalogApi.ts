import { fetchJson } from "./http";
import { LOCAL_HOST_BASE_URL } from "../voice/endpoints";

// Los tipos y los textos del catálogo viven en el core (el teléfono los usa igual).
export type { CatalogModel, ModelCapability, ModelCatalog, ModelDownload, ModelFit, ModelSwitch } from "@daimon/core";
import type { ModelCatalog, ModelDownload } from "@daimon/core";

/** `GET /v1/models/catalog`: qué modelos locales entran en esta máquina y por qué. */
export function getModelCatalog(): Promise<ModelCatalog> {
  return fetchJson(`${LOCAL_HOST_BASE_URL}/v1/models/catalog`, { cache: "no-store" });
}

const model = (id: string) => `${LOCAL_HOST_BASE_URL}/v1/models/${encodeURIComponent(id)}/download`;

/**
 * Arranca o reanuda la descarga. El host la rechaza si falta disco o el modelo no tiene origen. Con
 * `use`, al terminar queda en uso.
 */
export function startModelDownload(id: string, { use = false } = {}): Promise<ModelDownload> {
  return fetchJson(use ? `${model(id)}?use=true` : model(id), { method: "POST" });
}

/**
 * Pone en uso un modelo instalado. El host reinicia los motores y se reinicia él: deja de
 * contestar unos segundos, y el avance se lee después en `switch` del catálogo.
 */
export function useModel(id: string): Promise<{ switching: string }> {
  return fetchJson(`${LOCAL_HOST_BASE_URL}/v1/models/${encodeURIComponent(id)}/use`, { method: "POST" });
}

/** La corta dejando lo bajado: reanudar sigue desde ahí. */
export function pauseModelDownload(id: string): Promise<ModelDownload | null> {
  return fetchJson(`${model(id)}/pause`, { method: "POST" });
}

/** La corta y borra lo que estaba a medio bajar. */
export function cancelModelDownload(id: string): Promise<{ cancelled: boolean }> {
  return fetchJson(`${model(id)}/cancel`, { method: "POST" });
}
