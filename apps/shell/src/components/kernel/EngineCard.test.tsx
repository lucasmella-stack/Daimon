// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

import type { KernelEngineState, KernelResidency, KernelState } from "../../app/kernel/types";
import type { HostHealth } from "../../hooks/useHost";
import { EngineCard } from "./EngineCard";

function residency(overrides: Partial<KernelResidency> = {}): KernelResidency {
  return {
    state: "working",
    domain: "bun",
    tokens: 100,
    sinceSeconds: 5,
    detail: "ok",
    ...overrides,
  };
}

function state(engineOverrides: Partial<KernelEngineState> = {}): KernelState {
  const engine: KernelEngineState = {
    kind: "llama-native",
    label: "llama.cpp",
    online: true,
    occupiedTokens: 100,
    contextTokens: 8192,
    gpuName: null,
    residency: residency(),
    ...engineOverrides,
  };
  return { engine, kernel: null, modules: [], loadedAt: null };
}

afterEach(cleanup);

/** El nivel de residencia vive en el punto de color, no en el texto del badge. */
function dotFor(label: string): HTMLElement {
  const badge = screen.getByText(label);
  const dot = badge.querySelector<HTMLElement>("[data-testid='residency-dot']");
  if (!dot) throw new Error(`sin punto de color en "${label}"`);
  return dot;
}

describe("EngineCard: el indicador de residencia y sus estados", () => {
  it("working se pinta verde y nombra el mecanismo", () => {
    render(<EngineCard state={state({ residency: residency({ state: "working" }) })} />);
    expect(dotFor("kernel funcionando por KV").className).toMatch(/emerald/);
  });

  it("ready no es verde ni ámbar: los estados sirven, sólo que nadie los usó todavía", () => {
    render(
      <EngineCard
        state={state({
          residency: residency({ state: "ready", domain: null, tokens: null, detail: "todavía no se usó ninguno" }),
        })}
      />,
    );
    const badge = screen.getByText("listo, sin usar todavía");
    expect(badge.className).not.toMatch(/emerald/);
    expect(badge.className).not.toMatch(/amber/);
    expect(dotFor("listo, sin usar todavía").className).toMatch(/sky/);
  });

  it("stale se pinta ámbar, pide recompilar y el detail queda a la vista", () => {
    render(
      <EngineCard
        state={state({
          residency: residency({ state: "stale", domain: null, tokens: null, detail: "se compilaron con otra config del motor" }),
        })}
      />,
    );
    expect(screen.getByText("requiere recompilar").className).not.toMatch(/amber/);
    expect(dotFor("requiere recompilar").className).toMatch(/amber/);
    expect(screen.getByText("se compilaron con otra config del motor")).toBeTruthy();
  });

  it("unknown NUNCA se dibuja verde ni como residente, aunque el resto del engine diga online", () => {
    render(
      <EngineCard
        state={state({
          online: true,
          residency: residency({ state: "unknown", detail: "no se pudo leer la config viva del motor" }),
        })}
      />,
    );
    const badge = screen.getByText("no se puede verificar");
    expect(badge.className).not.toMatch(/emerald/);
    expect(badge.className).toMatch(/bg-field/);
    const dot = dotFor("no se puede verificar");
    expect(dot.className).not.toMatch(/emerald/);
    expect(dot.className).not.toMatch(/green/);
    expect(screen.queryByText("kernel funcionando por KV")).toBeNull();
    expect(screen.getByText("no se pudo leer la config viva del motor")).toBeTruthy();
  });
});

describe("EngineCard: la ocupación distingue 0 de null", () => {
  it("occupiedTokens=0 se lee 'no ocupa', no 'no reportado'", () => {
    render(<EngineCard state={state({ occupiedTokens: 0, contextTokens: 8192 })} />);
    expect(screen.getByText(/no ocupa/)).toBeTruthy();
    expect(screen.queryByText(/no reportado/)).toBeNull();
  });

  it("occupiedTokens=null se lee 'no reportado', nunca como si ocupara 0", () => {
    render(<EngineCard state={state({ occupiedTokens: null, online: true })} />);
    expect(screen.getByText(/no reportado/)).toBeTruthy();
    expect(screen.queryByText(/no ocupa/)).toBeNull();
  });
});

/**
 * La página se hacía muy larga con una fila por métrica. Las métricas simples
 * (título + valor, sin control) pasan a una rejilla de celdas; la residencia,
 * que es un control, sigue como fila arriba.
 */
// 23/11: el motor dejó de ser una rejilla propia arriba de todo; va en renglones dentro del
// panel «Estado» del tablero (dato a la izquierda, valor a la derecha).
describe("EngineCard: los datos del motor van en renglones", () => {
  const fullState = () =>
    state({
      gpuName: "RTX 4090",
      metrics: { prefillSeconds: 1.2, restoreSeconds: 0.4, nativeBytes: 2048 },
    });

  it("cada dato es un renglón con su nombre y su valor entero a mano", () => {
    render(<EngineCard state={fullState()} />);
    const facts = screen.getByTestId("engine-facts");
    expect(screen.queryByTestId("metric-grid")).toBeNull();

    for (const label of ["Backend", "Contexto ocupado", "Última carga", "Prefill", "Restore", "Estado nativo"]) {
      expect(within(facts).getByText(label).tagName).toBe("DT");
    }
    const value = within(facts).getByText("llama.cpp");
    expect(value.tagName).toBe("DD");
    // En una columna angosta el valor se corta: entero viaja en `title`.
    expect(value.getAttribute("title")).toBe("llama.cpp");
    // El GPU no va acá: está siempre a la vista en la barra del Cerebro (19/11).
    expect(within(facts).queryByText("GPU")).toBeNull();
    expect(screen.queryByText("RTX 4090")).toBeNull();
  });

  it("no trae caja ni título propios: los pone el panel que lo contiene", () => {
    const { container } = render(<EngineCard state={fullState()} />);
    expect(container.firstElementChild).toBe(screen.getByTestId("engine-facts"));
    expect(screen.queryByText("Motor")).toBeNull();
    expect(screen.getByTestId("engine-facts").className).not.toContain("rounded");
  });

  it("la residencia es el primer renglón, con su indicador, no un dato suelto", () => {
    render(<EngineCard state={state()} />);
    const first = screen.getByTestId("engine-facts").firstElementChild!;
    expect(first.textContent).toContain("Residencia");
    expect(within(first as HTMLElement).getByText("kernel funcionando por KV")).toBeTruthy();
    expect(first.getAttribute("data-testid")).toBeNull();
  });
});

describe("EngineCard por texto (sin estados KV, 5/11)", () => {
  it("no muestra la residencia ni las métricas de restore: no aplican", () => {
    render(
      <EngineCard
        state={state({
          kind: "text",
          label: "inyección por texto",
          residency: residency({ state: "absent", domain: null, tokens: null }),
          metrics: { restoreSeconds: null },
        })}
      />,
    );
    expect(screen.queryByText("Residencia")).toBeNull();
    expect(screen.queryByText("sin estados nativos")).toBeNull();
    expect(screen.queryByText("Restore")).toBeNull();
    expect(screen.getByText("inyección por texto")).toBeTruthy();
    expect(screen.getByText(/^100 \/ 8.?192$/)).toBeTruthy();
  });
});

/**
 * Los modelos del equipo local van en el Motor. Antes eran un grupo aparte al
 * final de la página («Equipo local») que repetía el GPU y el restore (19/11).
 */
describe("EngineCard: los modelos del equipo local", () => {
  const health = (team: HostHealth["local_team"]): HostHealth => ({
    status: "ok",
    hardware: { gpu_name: "NVIDIA GeForce GTX 1650", vram_gb: 4, ram_gb: 32, cpu_cores: 8, free_disk_gb: 100, has_cuda: true },
    local_backend: "llama.cpp",
    local_backend_status: "listo",
    local_team: team,
    cloud_backend: null,
  });
  const team = { ready: true, primary: "daimon-charla", helper: "daimon-helper", mode: "speculative", speculation: true };

  it("muestra el primario y el auxiliar; que esté listo no se dice", () => {
    render(<EngineCard state={state()} hostHealth={health(team)} />);
    // El modelo local de Daimon se nombra como en el resto de la app; el auxiliar, por su alias.
    expect(screen.getByText("Daimon-O")).toBeTruthy();
    expect(screen.queryByText("daimon-charla")).toBeNull();
    expect(screen.getByText("daimon-helper")).toBeTruthy();
    expect(screen.queryByText("Equipo local")).toBeNull();
    expect(screen.queryByText("NVIDIA GeForce GTX 1650")).toBeNull();
  });

  it("si el equipo no está listo, lo dice", () => {
    render(<EngineCard state={state()} hostHealth={health({ ...team, ready: false })} />);
    expect(screen.getByText("Equipo local").parentElement?.textContent).toContain("no listo");
  });

  it("sin equipo local lo dice en una sola celda; sin host, no inventa nada", () => {
    const { unmount } = render(<EngineCard state={state()} hostHealth={health(null)} />);
    expect(screen.getByText("sin equipo local")).toBeTruthy();
    unmount();
    render(<EngineCard state={state()} />);
    expect(screen.queryByText("Modelo local")).toBeNull();
    expect(screen.queryByText("Modelo primario")).toBeNull();
  });
});
