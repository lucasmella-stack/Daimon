/**
 * Cerebro → Modelos (antes Agentes), lo que comparten el escritorio y el teléfono (
 * §7 quater): las conexiones de la nube, los dos puestos del Equipo, el modo del chat y los CLIs.
 * Desde el teléfono se ve todo y se elige la conexión activa y el modo del chat; conectar (claves),
 * borrar, probar un proveedor o un CLI quedan en la PC.
 */

import { failure, type BotsClientOptions } from "./bots";
import type { ChatRoute } from "./phoneStatus";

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

/** Una conexión de la nube como la manda el host: nunca trae la clave, sólo si hay una. */
export interface ProviderConnectionSummary {
  id: string;
  provider: string;
  label: string;
  default_model: string;
  active: boolean;
  api_key_configured: boolean;
  status: ProviderConnectionStatus;
  model_count: number;
  /** Los tildados en la cajita de la API: si hay, los selectores ofrecen sólo ésos (16/12). */
  chosen_models?: string[];
}

const PROBE_TEXTS: Partial<Record<ProviderConnectionStatus, string>> = {
  available: "El proveedor y el modelo responden.",
  auth_error: "El proveedor rechazó la clave.",
  insufficient_balance: "La cuenta del proveedor no tiene saldo o cupo disponible.",
  rate_limited: "El proveedor está limitando los pedidos. Probá en un rato.",
  model_unavailable: "El modelo configurado no está disponible.",
  organization_blocked: "La política de la organización bloquea el acceso.",
  timeout: "El proveedor tardó demasiado en contestar.",
};

/** El host contesta en inglés y para el log; lo que no tiene traducción se muestra tal cual. */
export function probeText({ status, message }: { status: ProviderConnectionStatus; message: string }): string {
  return PROBE_TEXTS[status] ?? message;
}

/**
 * Las dos etiquetas de modelo: Arquitecto y Peón. Espejo de `services/host/daimon_host/model_tags.py`:
 * mismos ids en el wire, mismo orden, mismos rótulos.
 */
export type ModelTag = "arquitecto" | "peon";
export const MODEL_TAGS: readonly ModelTag[] = ["arquitecto", "peon"];
export const MODEL_TAG_LABELS: Record<ModelTag, string> = { arquitecto: "Arquitecto", peon: "Peón" };
/** Destino reservado: el `llama-server` local, que no es una conexión. */
export const LOCAL_TARGET = "local";

/** Adónde apunta una etiqueta según el host, con el `model_ref` ya resuelto. */
export interface ModelTagTarget {
  /** `local` o el id de la conexión. */
  target: string;
  /** Modelo concreto de esa conexión; null para el local. */
  model: string | null;
  model_ref: string;
}
export type ModelTagAssignments = Record<ModelTag, ModelTagTarget | null>;
export type ModelTagMode = "default" | "manual";
export interface ModelTagsState {
  tags: ModelTagAssignments;
  modes?: Record<ModelTag, ModelTagMode>;
}

/** Quién atiende un puesto, en palabras: el modelo local, o la conexión con su modelo. */
export function tagTargetText(target: ModelTagTarget | null, connections: ProviderConnectionSummary[]): string {
  if (!target) return "sin asignar";
  if (target.target === LOCAL_TARGET) return "modelo local";
  const connection = connections.find((item) => item.id === target.target);
  return [connection?.label ?? target.target, target.model].filter(Boolean).join(" · ");
}

/** Cómo se lee cada modo de ruteo del chat. */
export const CHAT_ROUTE_LABELS: Record<ChatRoute, string> = {
  local_only: "Sólo local",
  ask: "Local, y preguntar si falla",
  cloud_always: "Siempre nube",
};

/**
 * Quién puede contestar el chat ahora mismo. «Sólo local» pide un modelo local andando; «Siempre
 * nube», una nube en uso; y «preguntar si falla» necesita las dos cosas. El modo vigente se ofrece
 * igual aunque ya no se pueda: es lo que el host tiene guardado, y esconderlo mentiría.
 */
export function chatRouteOptions(localReady: boolean, cloudReady: boolean, current: ChatRoute | null): { value: ChatRoute; label: string }[] {
  const possible: Record<ChatRoute, boolean> = {
    local_only: localReady,
    ask: localReady && cloudReady,
    cloud_always: cloudReady,
  };
  return (Object.keys(CHAT_ROUTE_LABELS) as ChatRoute[])
    .filter((mode) => possible[mode] || mode === current)
    .map((mode) => ({ value: mode, label: CHAT_ROUTE_LABELS[mode] }));
}

/** Un CLI por suscripción (Claude Code, Codex, opencode) y si está en el PATH del host. */
export interface CliAgentStatus {
  id: string;
  binary: string;
  installed: boolean;
  /** El comando oficial que lo instala; un host anterior al 24/11 no lo manda. */
  install?: string;
}

/** Agentes por el host, para el teléfono: leer todo, elegir la conexión activa y el modo del chat. */
export function createAgentsClient(options: BotsClientOptions) {
  const base = () => (typeof options.baseUrl === "function" ? options.baseUrl() : options.baseUrl);
  const headers = (json = false): Record<string, string> => ({
    ...(json ? { "Content-Type": "application/json" } : {}),
    ...(options.headers?.() ?? {}),
  });
  const get = async <T>(path: string, what: string): Promise<T> => {
    const res = await options.fetch(`${base()}${path}`, { headers: headers() });
    if (!res.ok) throw await failure(res, `No se pudo leer ${what}`);
    return (await res.json()) as T;
  };
  return {
    connections: () => get<{ connections: ProviderConnectionSummary[] }>("/v1/provider-connections", "las conexiones").then((body) => body.connections),
    tags: () => get<ModelTagsState>("/v1/provider-connections/tags", "los puestos del Equipo"),
    clis: () => get<{ clis: CliAgentStatus[] }>("/v1/agent-kernel/cli-agents", "los CLIs").then((body) => body.clis),
    async activate(id: string): Promise<void> {
      const res = await options.fetch(`${base()}/v1/provider-connections/${encodeURIComponent(id)}/activate`, { method: "POST", headers: headers() });
      if (!res.ok) throw await failure(res, "No se pudo activar la conexión");
    },
    async setChatRoute(mode: ChatRoute): Promise<void> {
      const res = await options.fetch(`${base()}/v1/policy`, { method: "PUT", headers: headers(true), body: JSON.stringify({ mode }) });
      if (!res.ok) throw await failure(res, "No se pudo cambiar el modo del chat");
    },
  };
}
