import { fetchJson, hostHeaders } from "./http";
import { LOCAL_HOST_BASE_URL } from "../voice/endpoints";
import type { ModelTag } from "./modelTags";

const BASE = `${LOCAL_HOST_BASE_URL}/v1/provider-connections`;

export type ProviderConnectionStatus =
  | "unknown"
  | "available"
  | "auth_error"
  | "insufficient_balance"
  | "rate_limited"
  | "model_unavailable"
  | "organization_blocked"
  | "timeout"
  | "provider_error";

export interface ProviderConnection {
  id: string;
  provider: string;
  label: string;
  base_url: string;
  default_model: string;
  protocol: "openai_compatible";
  source: string;
  active: boolean;
  api_key_configured: boolean;
  status: ProviderConnectionStatus;
  model_count: number;
  /** Los que la persona tildó para el selector (16/12). Vacío = sólo el que está en uso. */
  chosen_models?: string[];
  /** Los que la conexión publica a precio cero, sabidos la última vez que listó sus modelos. */
  free_models?: string[];
  models_checked_at?: string | null;
  last_probe?: {
    ok: boolean;
    status: ProviderConnectionStatus;
    message: string;
    checked_at: string;
    latency_ms?: number | null;
  } | null;
  /** Etiqueta -> modelo concreto de esta conexión. El host lo manda siempre. */
  tags: Partial<Record<ModelTag, string>>;
}

export interface ProviderProbe {
  ok: boolean;
  status: ProviderConnectionStatus;
  message: string;
  checked_at: string;
  latency_ms?: number | null;
  served_model?: string | null;
}

export function listProviderConnections(): Promise<{ connections: ProviderConnection[] }> {
  return fetchJson(BASE, { cache: "no-store" });
}

export function createProviderConnection(input: {
  provider: string;
  label?: string;
  api_key?: string;
  base_url?: string;
  default_model?: string;
}): Promise<ProviderConnection> {
  return fetchJson(BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

/**
 * «Conectar OpenRouter» con un clic: el host abre el navegador en openrouter.ai y, cuando la
 * persona acepta, guarda la key él mismo. `opened: false` si no pudo abrir el navegador.
 */
export function connectOpenRouter(): Promise<{ authorize_url: string; opened: boolean; completed: number }> {
  return fetchJson(`${BASE}/openrouter/connect`, { method: "POST", headers: hostHeaders() });
}

/**
 * Cuántas conexiones de OpenRouter terminaron en el host. Si pasó el `completed` que devolvió
 * `connectOpenRouter`, la que se empezó ya está: con una conexión previa, mirar si hay key no alcanza.
 */
export function openRouterConnectCount(): Promise<{ completed: number }> {
  return fetchJson(`${BASE}/openrouter/connect`, { headers: hostHeaders() });
}

export function probeProviderConnection(id: string): Promise<ProviderProbe> {
  return fetchJson(`${BASE}/${id}/probe`, { method: "POST" });
}

export function discoverProviderModels(id: string): Promise<{
  ok: boolean;
  status: ProviderConnectionStatus;
  models: string[];
}> {
  return fetchJson(`${BASE}/${id}/models`, { cache: "no-store" });
}

/** Guarda los modelos tildados de una conexión: el selector muestra esos y el que está en uso. */
export function setChosenModels(id: string, models: string[]): Promise<ProviderConnection> {
  return fetchJson(`${BASE}/${id}/chosen-models`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ models }),
  });
}

/** Otra clave para una conexión que ya existe: mismo id, así los bots y los puestos la siguen. */
export function changeProviderApiKey(id: string, apiKey: string): Promise<ProviderConnection> {
  return fetchJson(`${BASE}/${id}/api-key`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ api_key: apiKey }),
  });
}

export function activateProviderConnection(id: string): Promise<ProviderConnection> {
  return fetchJson(`${BASE}/${id}/activate`, { method: "POST" });
}

export async function deleteProviderConnection(id: string): Promise<void> {
  const response = await fetch(`${BASE}/${id}`, {
    method: "DELETE",
    headers: hostHeaders(),
  });
  if (!response.ok) throw new Error(`No se pudo borrar la conexión (HTTP ${response.status})`);
}
