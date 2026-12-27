// Registry de providers del kernel. El default lee los endpoints actuales
// (roster de host-rs + artefactos del host Python). El backend del sidecar
// nativo se puede enchufar después sin tocar el panel:
//
//   import { registerKernelApiProvider } from "@daimon/shell/app/kernel/provider";
//   registerKernelApiProvider(mySidecarApi);
//
// Y también queda disponible en window para enchufarlo en runtime desde otro
// bundle (chunk lazy, script externo, devtools):
//
//   window.__daimonKernel.register(mySidecarApi)

import { fetchJson, hostHeaders } from "../http.js";
import { mockKernelApi } from "./mockProvider.js";
import { LOCAL_HOST_BASE_URL } from "../../voice/endpoints.js";
import type {
  KernelApi,
  KernelEngineKind,
  KernelEngineState,
  KernelModule,
  KernelState,
  ModuleDraft,
  ModuleWriter,
  NewModuleInput,
  NewModuleResult,
  TestedDraft,
} from "./types.js";

declare global {
  interface Window {
    __daimonKernel?: {
      register: (provider: KernelApi) => void;
    };
  }
}

/** Maqueta para ajustar la estética sin backend (VITE_DAIMON_KERNEL_MOCK=1). */
const USE_MOCK = import.meta.env.VITE_DAIMON_KERNEL_MOCK === "1";

/** El provider activo. Null = todavía no se registró ninguno (se usa el default). */
let registeredProvider: KernelApi | null = null;

/** Reemplaza el backend del kernel. Único punto de extensión del panel. */
export function registerKernelApiProvider(provider: KernelApi): void {
  registeredProvider = provider;
}

export function getKernelApiProvider(): KernelApi {
  if (registeredProvider) return registeredProvider;
  if (USE_MOCK) return mockKernelApi;
  return defaultKernelApi;
}

/* ------------------------------------------------------------------ *
 * Implementación por defecto — endpoints actuales
 * ------------------------------------------------------------------ */

interface RosterSporeWire {
  name: string;
  domain: string;
  keywords: string[];
}

interface RosterResponse {
  candidates: number;
  spores: RosterSporeWire[];
}

interface KnowledgeArtifactWire {
  name: string;
  file: string;
  size_bytes: number;
  modified_at: number;
}

interface KnowledgeResponse {
  dir: string;
  spores: KnowledgeArtifactWire[];
}

interface SporeWire {
  name: string;
  path: string;
  size_bytes: number;
  modified_at: number;
  domain_label: string;
  model_name: string;
  corpus_token_count: number;
}

interface HostHealthWire {
  status: string;
  hardware: {
    gpu_name: string | null;
    vram_gb: number;
    ram_gb: number;
    cpu_cores: number;
    free_disk_gb: number;
    has_cuda: boolean;
  };
  local_backend: string;
  local_backend_status: string;
}

function kindFromBackend(localBackend: string): KernelEngineKind {
  switch (localBackend.toLowerCase()) {
    case "spore":
      return "sidecar-hf";
    case "llama.cpp":
    case "llama":
      return "llama-native";
    case "text":
    // Ollama no tiene slots: el saber va por texto (backends/local_switch.py).
    case "ollama":
      return "text";
    default:
      return "unknown";
  }
}

/**
 * El camino nuevo: `/v1/kernel/state` ya entrega el `KernelState` armado desde
 * las fuentes de verdad (kernel.json + states_manifest + loader). Si el host
 * todavía no expone el endpoint (404), se cae al ensamblado legacy de abajo.
 */
async function loadFromKernelEndpoint(signal?: AbortSignal): Promise<KernelState | null> {
  try {
    const res = await fetch(`${LOCAL_HOST_BASE_URL}/v1/kernel/state`, {
      headers: hostHeaders(),
      signal,
    });
    if (!res.ok) return null;
    const state = (await res.json()) as KernelState;
    // Sanidad mínima: el contrato pide engine y modules.
    if (!state || typeof state !== "object" || !("engine" in state)) return null;
    return { ...state, loadedAt: Date.now() };
  } catch {
    return null;
  }
}

/** El eslabón entre el roster (host-rs) y los artefactos en disco (host). */
export async function loadKernelState(signal?: AbortSignal): Promise<KernelState> {
  const native = await loadFromKernelEndpoint(signal);
  if (native) return native;
  const [rosterRes, knowledgeRes, activeRes, sporesRes, healthRes] = await Promise.all([
    fetch(`${LOCAL_HOST_BASE_URL}/v1/spore/roster`, { headers: hostHeaders(), signal }),
    fetch(`${LOCAL_HOST_BASE_URL}/v1/spores/knowledge`, { headers: hostHeaders(), signal }),
    fetch(`${LOCAL_HOST_BASE_URL}/v1/spores/active`, { headers: hostHeaders(), signal }),
    fetch(`${LOCAL_HOST_BASE_URL}/v1/spores`, { headers: hostHeaders(), signal }),
    fetch(`${LOCAL_HOST_BASE_URL}/health`, { headers: hostHeaders(), signal }),
  ]);

  const roster: RosterResponse = rosterRes.ok
    ? ((await rosterRes.json()) as RosterResponse)
    : { candidates: 0, spores: [] };
  const knowledge: KnowledgeResponse = knowledgeRes.ok
    ? ((await knowledgeRes.json()) as KnowledgeResponse)
    : { dir: "", spores: [] };
  const active: string[] = activeRes.ok ? ((await activeRes.json()) as string[]) : [];
  const sporesList: SporeWire[] = sporesRes.ok ? ((await sporesRes.json()) as SporeWire[]) : [];
  const health: HostHealthWire | null = healthRes.ok
    ? ((await healthRes.json()) as HostHealthWire)
    : null;

  const artifactsByName = new Map(knowledge.spores.map((a) => [a.name, a]));
  const sporesByName = new Map(sporesList.map((s) => [s.name, s]));
  const activeSet = new Set(active);

  const modules: KernelModule[] = roster.spores.map((spore) => {
    const artifact = artifactsByName.get(spore.name);
    const sporeArtifact = sporesByName.get(spore.name);
    const artifactName = artifact?.file ?? sporeArtifact?.path ?? null;
    const id = artifactName ?? spore.name;
    const isKernel = spore.name.toLowerCase() === "kernel" || spore.domain.toLowerCase() === "kernel";
    const status = !artifact && !sporeArtifact
      ? "missing"
      : activeSet.has(id) || activeSet.has(spore.name) || activeSet.has(sporeArtifact?.path ?? "")
        ? "loaded"
        : "available";
    return {
      id,
      name: spore.name,
      domain: spore.domain,
      role: isKernel ? "kernel" : "module",
      keywords: spore.keywords,
      status,
      sizeBytes: sporeArtifact?.size_bytes ?? artifact?.size_bytes ?? 0,
      corpusTokens: sporeArtifact?.corpus_token_count ?? null,
      modelName: sporeArtifact?.model_name ?? null,
      artifactName,
    };
  });

  const kernel = modules.find((m) => m.role === "kernel") ?? null;
  const engine: KernelEngineState = {
    kind: health ? kindFromBackend(health.local_backend) : "unknown",
    label: health ? health.local_backend_status : "sin host",
    online: Boolean(health),
    occupiedTokens: null,
    contextTokens: null,
    gpuName: health?.hardware.gpu_name ?? null,
    // Este camino legacy no consulta `GET /slots`: no tiene cómo probar
    // residencia. `unknown` con el motivo, nunca `resident` — inventar el
    // estado acá sería la misma mentira que la tarea 1 sacó del host.
    residency: {
      state: "unknown",
      domain: null,
      tokens: null,
      sinceSeconds: null,
      detail: "Camino legacy (roster de host-rs): no sabe si algún turno se resolvió por KV, así que no afirma nada.",
    },
  };

  return {
    engine,
    kernel,
    modules: modules.filter((m) => m.role === "module"),
    loadedAt: Date.now(),
  };
}

const defaultKernelApi: KernelApi = {
  load: (signal) => loadKernelState(signal),
  setEnabled: async (id: string, enabled: boolean) => {
    await fetchJson(`${LOCAL_HOST_BASE_URL}/v1/kernel/modules/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    });
  },
  create: (input: NewModuleInput) =>
    fetchJson<NewModuleResult>(`${LOCAL_HOST_BASE_URL}/v1/kernel/modules`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
  draft: (description: string, source: string, writer: ModuleWriter) =>
    fetchJson<TestedDraft>(`${LOCAL_HOST_BASE_URL}/v1/kernel/modules/draft`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ description, source, writer }),
    }),
  check: (draft: ModuleDraft) =>
    fetchJson<TestedDraft>(`${LOCAL_HOST_BASE_URL}/v1/kernel/modules/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(draft),
    }),
  remove: async (id: string) => {
    await fetchJson(`${LOCAL_HOST_BASE_URL}/v1/kernel/modules/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  restore: async () => {
    await fetchJson(`${LOCAL_HOST_BASE_URL}/v1/kernel/modules/restore`, { method: "POST" });
  },
};

/* Exposición global para enchufar el backend nativo sin imports. */
if (typeof window !== "undefined") {
  window.__daimonKernel = { register: registerKernelApiProvider };
}
