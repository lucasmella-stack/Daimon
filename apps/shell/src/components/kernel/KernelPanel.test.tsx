// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

import { setBrainTab } from "../../hooks/useBrainTab";
import type { KernelState } from "../../app/kernel/types";
import { KernelPanel, type KernelPanelProps } from "./KernelPanel";

// Las secciones de modelos se mockean para poder probar que Kernel ya NO las
// monta: viven en Modelos desde el 30/9.
vi.mock("../settings/ApiKeySection", () => ({
  ApiKeySection: () => <div data-testid="provider-connections" />,
}));
vi.mock("../settings/ArchitectureSection", () => ({
  ArchitectureSection: () => <div data-testid="architecture" />,
}));

let kernelState: KernelState | null = null;
let kernelLoading = false;
let kernelError: string | null = null;

vi.mock("../../hooks/useKernelModules", () => ({
  useKernelModules: () => ({
    state: kernelState,
    loading: kernelLoading,
    online: Boolean(kernelState?.engine.online),
    error: kernelError,
    refresh: () => {},
    toggleModule: async () => {},
    createModule: async () => ({ id: "x", reloaded: true, detail: null }),
  }),
}));

function buildState(): KernelState {
  return {
    engine: {
      kind: "llama-native",
      label: "llama.cpp",
      online: true,
      occupiedTokens: 0,
      contextTokens: 8192,
      gpuName: null,
      residency: { state: "working", domain: "bun", tokens: 100, sinceSeconds: 5, detail: "ok" },
      metrics: { restoreSeconds: 0.5 },
    },
    kernel: null,
    modules: [],
    loadedAt: 1,
  };
}

function props(): KernelPanelProps {
  return {
    host: { refresh: () => {}, health: null } as unknown as KernelPanelProps["host"],
  };
}

afterEach(() => {
  setBrainTab("kernel");
  kernelState = null;
  kernelLoading = false;
  kernelError = null;
  cleanup();
});

describe("KernelPanel: el kernel y nada más", () => {
  // Lucas, 30/9: los modelos, las conexiones y la arquitectura van en Modelos.
  it("ya no muestra los modelos ni las conexiones de nube", () => {
    kernelState = buildState();
    setBrainTab("kernel");
    render(<KernelPanel {...props()} />);

    expect(screen.queryByTestId("model-selector")).toBeNull();
    expect(screen.queryByTestId("provider-connections")).toBeNull();
    expect(screen.queryByTestId("architecture")).toBeNull();
  });

  it("el motor y los modelos locales van dentro del panel «Estado», no en un bloque aparte", () => {
    kernelState = buildState();
    setBrainTab("kernel");
    const host = {
      refresh: () => {},
      health: { local_team: { ready: true, primary: "daimon-charla", helper: "daimon-helper" }, hardware: { gpu_name: "GTX 1650" } },
    } as unknown as KernelPanelProps["host"];
    render(<KernelPanel host={host} />);

    // «Equipo local» era un grupo aparte que repetía el GPU (19/11); «Motor», una rejilla arriba (23/11).
    expect(screen.queryByText("Equipo local")).toBeNull();
    expect(screen.queryByText("Motor")).toBeNull();
    const check = screen.getByRole("region", { name: "Estado" });
    expect(within(check).getByText("Backend")).toBeTruthy();
    expect(within(check).getByText("Modelo primario")).toBeTruthy();
  });
});

/**
 * Red de seguridad antes del refactor de marcado (KERNEL-PLANO-BRIEF.md): las
 * ramas de error y de carga no tenían ningún test propio. Se restylean junto
 * con las tarjetas (pierden la caja redondeada) — esto prueba que el mensaje
 * sigue apareciendo tal cual, sin importar cómo se dibuje.
 */
describe("KernelPanel: error y carga sin estado", () => {
  it("sin estado y con error, explica que no se pudo cargar el kernel", () => {
    kernelState = null;
    kernelError = "el host no respondió";
    setBrainTab("kernel");
    render(<KernelPanel {...props()} />);

    expect(screen.getByText(/no se pudo cargar el estado del kernel/i)).toBeTruthy();
    expect(screen.getByText(/el host no respondió/)).toBeTruthy();
  });

  it("sin estado y cargando, muestra el mensaje de carga", () => {
    kernelState = null;
    kernelLoading = true;
    setBrainTab("kernel");
    render(<KernelPanel {...props()} />);

    expect(screen.getByText(/cargando el cerebro/i)).toBeTruthy();
  });
});
