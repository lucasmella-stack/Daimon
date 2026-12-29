/**
 * Los proveedores de modelos, sus nombres y los puestos del Equipo vistos desde el panel: lo mismo en
 * el escritorio (Cerebro → Modelos) y en el teléfono. Puro:
 * recibe lo que el host dijo de conexiones, modelos y CLIs. El escritorio los reexporta.
 */

import { failure, type BotsClientOptions } from "./bots";
import { LOCAL_TARGET, type CliAgentStatus, type ModelTag, type ModelTagTarget, type ProviderConnectionSummary } from "./agents";

/** Lo que estas reglas necesitan de una conexión (la del escritorio trae más campos). */
type Connection = Pick<
  ProviderConnectionSummary,
  "id" | "provider" | "label" | "default_model" | "active" | "status" | "model_count" | "chosen_models"
>;

export interface ProviderInfo {
  id: string;
  name: string;
  /** Archivo en `/providers/`; sin logo (el personalizado) se dibuja un enchufe. */
  logo?: string;
  /** El archivo para los temas claros, si el logo es blanco (Kimi) o muy claro (NVIDIA). */
  logoOnLight?: string;
  /** El logo es de un solo tono (así es la marca): se pinta con el color del texto. */
  mono?: boolean;
}

export const API_PROVIDERS: readonly ProviderInfo[] = [
  { id: "deepseek", name: "DeepSeek", logo: "deepseek.svg" },
  { id: "zhipu", name: "Z.ai / GLM", logo: "zhipu.svg" },
  { id: "xiaomi", name: "Xiaomi MiMo", logo: "xiaomi.svg", mono: true },
  { id: "dashscope", name: "Qwen", logo: "dashscope.svg" },
  { id: "openai", name: "OpenAI", logo: "openai.svg", mono: true },
  { id: "gemini", name: "Google Gemini", logo: "gemini.svg" },
  { id: "openrouter", name: "OpenRouter", logo: "openrouter.svg", mono: true },
  { id: "mistral", name: "Mistral", logo: "mistral.svg" },
  { id: "groq", name: "Groq", logo: "groq.svg", mono: true },
  { id: "xai", name: "xAI Grok", logo: "xai.svg", mono: true },
  { id: "together", name: "Together AI", logo: "together.svg" },
  { id: "fireworks", name: "Fireworks", logo: "fireworks.svg" },
  { id: "cerebras", name: "Cerebras", logo: "cerebras.svg" },
  { id: "moonshot", name: "Moonshot Kimi", logo: "moonshot.svg", logoOnLight: "moonshot-light.svg" },
  // La suscripción de Kimi para programar: su propia puerta, con la clave de la consola de Kimi Code.
  { id: "kimi-code", name: "Kimi Code (suscripción)", logo: "moonshot.svg", logoOnLight: "moonshot-light.svg" },
  { id: "nvidia", name: "NVIDIA NIM", logo: "nvidia.svg", logoOnLight: "nvidia-light.svg" },
  { id: "siliconflow", name: "SiliconFlow", logo: "siliconflow.svg" },
  { id: "huggingface", name: "Hugging Face", logo: "huggingface.svg" },
  { id: "deepinfra", name: "DeepInfra", logo: "deepinfra.svg" },
  { id: "custom", name: "Personalizado" },
];

/** Los que entran por la suscripción de su CLI, sin API key. El id es el del agente. */
export const SUBSCRIPTION_CLIS: readonly ProviderInfo[] = [
  { id: "claude-code", name: "Claude Code", logo: "claude-code.svg" },
  { id: "codex", name: "Codex", logo: "codex.svg" },
  { id: "opencode", name: "opencode", logo: "opencode.svg", mono: true },
  { id: "antigravity", name: "Gemini (Antigravity)", logo: "gemini.svg" },
  { id: "qwen-code", name: "Qwen Code", logo: "dashscope.svg" },
];

/** CLIs que el Equipo nombra y no son una cajita: el revisor Qwen corre sobre opencode. */
export const TEAM_CLIS: readonly ProviderInfo[] = [{ id: "opencode-qwen", name: "Qwen CLI", logo: "opencode.svg", mono: true }];

export type ProviderTileState = "sin conectar" | "conectado" | "en uso" | "con problema";

const HEALTHY = new Set(["available", "unknown"]);

/**
 * Cómo está un proveedor según sus conexiones del host: en uso si alguna es la
 * activa, con problema si ninguna responde bien, conectado si hay alguna sana.
 */
export function providerTileState(connections: Connection[]): ProviderTileState {
  if (connections.length === 0) return "sin conectar";
  if (connections.some((c) => c.active)) return "en uso";
  return connections.some((c) => HEALTHY.has(c.status)) ? "conectado" : "con problema";
}

/** Los modelos que suman las conexiones de un proveedor. */
export function providerModelCount(connections: Connection[]): number {
  return connections.reduce((sum, c) => sum + c.model_count, 0);
}

const KNOWN = new Set(API_PROVIDERS.filter((p) => p.id !== "custom").map((p) => p.id));

/** Las conexiones de un proveedor; las de uno que no está en el catálogo caen en Personalizado. */
export function connectionsOf<C extends Connection>(providerId: string, connections: C[]): C[] {
  return connections.filter((c) => (providerId === "custom" ? !KNOWN.has(c.provider) : c.provider === providerId));
}


const MODEL_NAMES: Record<string, string> = {
  "deepseek-flash": "DeepSeek V4.1 Flash",
  "deepseek-v4-pro": "DeepSeek V4 Pro",
};

/** Los que acaba de publicar el proveedor activo (`GET /v1/cloud/models`): ganan a la tabla. */
let published: Record<string, string> = {};

export function rememberModelNames(names: Record<string, string> | undefined): void {
  published = names ?? {};
}

/** El nombre publicado de un modelo, o `null` si el id ya es su nombre. */
export function modelName(id: string): string | null {
  return published[id] ?? MODEL_NAMES[id] ?? null;
}

/** Cómo se lee un modelo en una lista: su nombre publicado, o el id si no hay otro. */
export function modelLabel(id: string): string {
  return modelName(id) ?? id;
}

export interface SlotTarget {
  /** `local` o el id de la conexión. */
  target: string;
  /** El modelo de esa conexión; `null` para el local. */
  model: string | null;
}

export interface SlotOption {
  /** `local`, `<conexión>/<modelo>` o `cli:<id>`. */
  value: string;
  label: string;
  /** El proveedor (para el logo), `local` o el id del CLI. */
  provider: string;
}

/** El revisor por CLI: Qwen (opencode) revisa en lugar del modelo del Arquitecto. */
export const CLI_QWEN_REVIEW = "cli:qwen-review";

export const CLI_LABELS: Record<string, string> = {
  "claude-code": "Claude Code",
  antigravity: "Gemini (Antigravity)",
  codex: "Codex",
  "opencode-qwen": "Qwen CLI",
};

/** Lo que se puede elegir a mano: el local, cada modelo de cada conexión y los CLIs instalados. */
export function slotOptions(
  tag: ModelTag,
  connections: Connection[],
  modelsByConnection: Record<string, string[]>,
  clis: CliAgentStatus[] | null,
  { onlyChosen = false }: { onlyChosen?: boolean } = {},
): SlotOption[] {
  const options: SlotOption[] = [{ value: LOCAL_TARGET, label: "Modelo local", provider: LOCAL_TARGET }];
  for (const connection of connections) {
    const listed = modelsByConnection[connection.id];
    // Sin catálogo pedido todavía, al menos el modelo por defecto de la conexión.
    const catalog = listed && listed.length > 0 ? listed : [connection.default_model];
    // Los puestos del Equipo ofrecen sólo los tildados en la cajita, como el selector del chat
    // (optimus 16/12: AI/ML trae 776). Visión y el Proactivo no: filtran el catálogo entero.
    const chosen = onlyChosen ? (connection.chosen_models ?? []) : [];
    const models = chosen.length > 0 ? chosen : catalog;
    // Se nombra por el proveedor; la etiqueta de la conexión sólo desempata dos cuentas del mismo.
    const twins = connections.filter((other) => other.provider === connection.provider).length > 1;
    const origin = twins ? connection.label : (API_PROVIDERS.find((p) => p.id === connection.provider)?.name ?? connection.label);
    for (const model of models) {
      options.push({ value: `${connection.id}/${model}`, label: `${modelLabel(model)} · ${origin}`, provider: connection.provider });
    }
  }
  const installed = new Set((clis ?? []).filter((cli) => cli.installed).map((cli) => cli.id));
  if (tag === "peon") {
    for (const id of ["claude-code", "codex", "opencode-qwen"]) {
      if (installed.has(id)) options.push({ value: `cli:${id}`, label: `${CLI_LABELS[id]} (suscripción)`, provider: id });
    }
  } else if (installed.has("opencode-qwen")) {
    options.push({ value: CLI_QWEN_REVIEW, label: "Qwen CLI (revisa)", provider: "opencode-qwen" });
  }
  return options;
}

/** El valor de `slotOptions` que corresponde a una etiqueta del host. */
export function slotValue(tag: ModelTagTarget | null): string {
  if (!tag) return "";
  return tag.target === LOCAL_TARGET ? LOCAL_TARGET : `${tag.target}/${tag.model ?? ""}`;
}

/** Parte un valor de `slotOptions` de conexión en destino y modelo. */
export function parseSlotValue(value: string): SlotTarget {
  if (value === LOCAL_TARGET) return { target: LOCAL_TARGET, model: null };
  // El id de conexión no lleva barras; el modelo sí puede (`meta-llama/…`).
  const cut = value.indexOf("/");
  if (cut < 0) return { target: value, model: null };
  return { target: value.slice(0, cut), model: value.slice(cut + 1) || null };
}

/** Si el Proactivo mira por su cuenta y con qué modelo piensa (`/v1/observer`). */
export interface ObserverConfig {
  enabled: boolean;
  /** `local` o el id de una conexión de nube. */
  target: string;
  model: string | null;
  /** `false` = la conexión elegida ya no sirve: piensa el local. */
  available?: boolean;
}

/** El Equipo por el host, para el teléfono: los modelos de cada conexión, los puestos y el Proactivo. */
export function createTeamClient(options: BotsClientOptions) {
  const base = () => (typeof options.baseUrl === "function" ? options.baseUrl() : options.baseUrl);
  const headers = (json = false): Record<string, string> => ({
    ...(json ? { "Content-Type": "application/json" } : {}),
    ...(options.headers?.() ?? {}),
  });
  const send = async <T>(path: string, init: RequestInit, what: string): Promise<T> => {
    const res = await options.fetch(`${base()}${path}`, init);
    if (!res.ok) throw await failure(res, what);
    return (await res.json()) as T;
  };
  return {
    /** Los modelos que trae la API de una conexión. */
    models: (id: string) =>
      send<{ models: string[] }>(`/v1/provider-connections/${encodeURIComponent(id)}/models`, { headers: headers() }, "No se pudo leer los modelos").then((body) => body.models),
    /** Un puesto a mano: el local o un modelo de una conexión. */
    assign: (tag: ModelTag, target: string, model: string | null) =>
      send<{ tags: Record<ModelTag, ModelTagTarget | null>; modes?: Record<ModelTag, "default" | "manual"> }>(
        `/v1/provider-connections/tags/${tag}`,
        { method: "PUT", headers: headers(true), body: JSON.stringify(model ? { target, model } : { target }) },
        "No se pudo asignar el modelo",
      ),
    /** «Por defecto» (lo elige Daimon) o «Manual». */
    setMode: (tag: ModelTag, mode: "default" | "manual") =>
      send<{ tags: Record<ModelTag, ModelTagTarget | null>; modes?: Record<ModelTag, "default" | "manual"> }>(
        `/v1/provider-connections/tags/${tag}/mode`,
        { method: "PUT", headers: headers(true), body: JSON.stringify({ mode }) },
        "No se pudo cambiar el modo del puesto",
      ),
    observer: () => send<ObserverConfig>("/v1/observer", { headers: headers() }, "No se pudo leer el Proactivo"),
    setObserver: (enabled: boolean, target: string, model: string | null) =>
      send<ObserverConfig>(
        "/v1/observer",
        { method: "PUT", headers: headers(true), body: JSON.stringify(model ? { enabled, target, model } : { enabled, target }) },
        "No se pudo guardar el Proactivo",
      ),
  };
}
