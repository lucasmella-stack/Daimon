/**
 * Provider de maqueta para ajustar la estética del Cerebro sin backend.
 *
 * Los datos son reales: salen de `/v1/kernel/state` con los 19 estados nativos
 * compilados contra gpt-oss-20b el 2026-08-19. Sirve para iterar el diseño del
 * circuito con la app corriendo sola.
 *
 * Se activa con `VITE_DAIMON_KERNEL_MOCK=1`; en cualquier otro caso el registry
 * usa el provider real y este archivo no se importa.
 */
import type { KernelApi, KernelContent, KernelModule, KernelState } from "./types";

const MODULES: Array<[string, KernelModule["status"], number, number, number]> = [
  ["bun", "loaded", 2124, 57, 5],
  ["daimon", "available", 658, 57, 8],
  ["docker", "available", 1473, 47, 8],
  ["fastapi", "available", 1276, 47, 7],
  ["git", "available", 1380, 47, 9],
  ["github", "available", 1443, 48, 7],
  ["huggingface", "available", 1673, 52, 7],
  ["playwright", "available", 1576, 51, 7],
  ["pnpm", "available", 1164, 45, 6],
  ["polars", "available", 2043, 58, 7],
  ["pydantic", "available", 1313, 48, 6],
  ["pytest", "available", 1292, 47, 7],
  ["react", "available", 1113, 45, 8],
  ["ssh", "available", 1136, 46, 10],
  ["tailwind", "available", 1263, 47, 8],
  ["typescript", "available", 1102, 45, 8],
  ["uv", "available", 2633, 61, 8],
  ["vitest", "available", 1363, 48, 7],
];

const KEYWORDS: Record<string, string[]> = {
  uv: ["uv", "uv venv", "uv add", "uv sync", "uvx", "astral", "pyproject"],
  pnpm: ["pnpm", "pnpm add", "workspace", "lockfile"],
  docker: ["docker", "compose", "dockerfile", "imagen"],
};

/** Módulos "cargados" en la maqueta; el toggle del panel los mueve. */
const loadedIds = new Set<string>(["bun"]);
const disabledIds = new Set<string>();

function buildState(): KernelState {
  const modules: KernelModule[] = MODULES.map(([name, status, tokens, mb, kw]) => ({
    id: name,
    name,
    domain: name,
    role: "module",
    keywords: KEYWORDS[name] ?? Array.from({ length: kw }, (_, i) => `${name}-${i + 1}`),
    status: loadedIds.has(name) ? "loaded" : status,
    enabled: !disabledIds.has(name),
    sizeBytes: mb * 1024 * 1024,
    corpusTokens: tokens,
    modelName: "gpt-oss-20b",
    artifactName: `combo_${name}.bin`,
  }));

  return {
    engine: {
      kind: "llama-native",
      label: "llama.cpp · estados nativos (kernel+módulo)",
      online: true,
      // El kernel vive en el slot restaurado: no gasta ventana de contexto.
      occupiedTokens: 0,
      contextTokens: 8192,
      gpuName: "NVIDIA GeForce GTX 1650",
      residency: {
        state: "working",
        domain: "bun",
        tokens: 2124,
        sinceSeconds: 42,
        detail: "el último turno de bun se resolvió por KV hace 42 s",
      },
      metrics: { prefillSeconds: 85.3, restoreSeconds: 0.01, nativeBytes: 32 * 1024 * 1024 },
    },
    kernel: {
      id: "kernel",
      name: "kernel",
      domain: "daimon/kernel",
      role: "kernel",
      keywords: [],
      status: "loaded",
      sizeBytes: 32 * 1024 * 1024,
      corpusTokens: 2260,
      modelName: "gpt-oss-20b",
      artifactName: "kernel.bin",
      extra: { facts: 38, modulePointers: 21 },
    },
    modules,
    content: CONTENT,
    loadedAt: Date.now(),
  };
}

const CONTENT: KernelContent = {
  sections: [
    {
      title: "Identidad y estilo",
      facts: [
        { key: "daimon.author.name", value: "Lucas Mella", is: "quien creó Daimon" },
        { key: "daimon.answer.style", value: "directo", is: "cómo contesta" },
      ],
    },
    {
      title: "Las cinco reglas duras",
      facts: [{ key: "daimon.rule1", value: "verificar el artefacto", is: "la regla 1" }],
    },
  ],
  pointers: [
    { id: "uv", description: "gestor de paquetes de Python" },
    { id: "idott", description: "el producto localizador Bluetooth iDott" },
  ],
};

export const mockKernelApi: KernelApi = {
  async load() {
    return buildState();
  },
  async setEnabled(id: string, enabled: boolean) {
    // La maqueta no persiste: al recargar la app vuelve al estado base.
    if (enabled) disabledIds.delete(id);
    else disabledIds.add(id);
  },
  async create(input) {
    return { id: input.name, reloaded: false, detail: "La maqueta no crea módulos." };
  },
};
