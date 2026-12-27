// @vitest-environment jsdom
import { useEffect } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import type { AgentRunSummary } from "@daimon/core";
import { EditorPanel } from "./EditorPanel";
import { OpenInWindow } from "./editor/OpenInWindow";

/**
 * El modo Argos en el Editor: los paneles reales como cubos y pantallas. Las cuentas de los lugares
 * se prueban en `argosLayout.test.ts`; acá, que nada se reinicie y que cada cosa se abra y se cierre.
 */
const size = vi.hoisted(() => ({ width: 1120 as number | null, height: 780 as number | null }));
const seen = vi.hoisted(() => ({ terminalMounts: 0, browserSlot: undefined as HTMLElement | null | undefined }));

vi.mock("./editor/TerminalView", () => ({
  TerminalView: () => {
    useEffect(() => {
      seen.terminalMounts += 1;
    }, []);
    return <div data-testid="terminal" className="xterm" />;
  },
}));
vi.mock("./editor/BrowserPane", () => ({
  BrowserPane: ({ headerSlot }: { headerSlot?: HTMLElement | null }) => {
    seen.browserSlot = headerSlot;
    return <div data-testid="browser" />;
  },
}));
vi.mock("./editor/DiffPane", () => ({ DiffPane: () => <div data-testid="diff" /> }));
vi.mock("./editor/GitPane", () => ({ GitPane: () => <div data-testid="git" /> }));
vi.mock("./editor/FilesPane", () => ({ FilesPane: ({ path }: { path: string | null }) => <div data-testid="files">{path}</div> }));
vi.mock("./editor/FolderPane", () => ({
  FolderPane: ({ onOpenFile }: { onOpenFile: (path: string) => void }) => <OpenInWindow name="precios.py" onOpen={() => onOpenFile("precios.py")} />,
}));
vi.mock("./editor/SummaryPane", () => ({ SummaryPane: ({ onOpenDiff }: { onOpenDiff: () => void }) => <button data-testid="summary" onClick={onOpenDiff} /> }));
const keys = vi.hoisted(() => ({ names: [] as string[] | null, error: null as string | null, save: vi.fn(async () => {}), enabled: [] as boolean[] }));
vi.mock("../hooks/useProjectVault", () => ({
  useProjectVault: (_workspace: string, enabled: boolean) => {
    keys.enabled.push(enabled);
    return { workspace: _workspace, names: keys.names, error: keys.error, save: keys.save, remove: vi.fn() };
  },
}));
vi.mock("../hooks/useElementWidth", () => ({ useElementWidth: () => size.width, useElementHeight: () => size.height }));
vi.mock("../hooks/useMediaQuery", () => ({ useMediaQuery: () => true }));

// Ninguna de estas ventanas real depende del test: cortan la red, los
// WebSockets y el File System Access API que EditorPanel monta al renderizar.
vi.mock("../hooks/useWorkspaceFiles", () => ({
  useWorkspaceFiles: () => ({
    files: [],
    refresh: vi.fn(async () => {}),
    readFile: vi.fn(async () => ""),
    writeFile: vi.fn(async () => {}),
  }),
  findNodeByPath: () => null,
}));

vi.mock("../hooks/useLocalDirectoryWorkspace", () => ({
  isLocalWorkspaceId: (value: string) => value.startsWith("local:"),
  useLocalDirectoryWorkspace: () => ({
    filesApi: {
      files: [],
      refresh: vi.fn(async () => {}),
      readFile: vi.fn(async () => ""),
      writeFile: vi.fn(async () => {}),
    },
    id: "",
    isOpen: false,
    isRepo: false,
    name: "",
    open: vi.fn(async () => null),
    restore: vi.fn(async () => false),
    close: vi.fn(async () => {}),
    restoring: false,
    supported: false,
  }),
}));

vi.mock("../hooks/usePtyTerminal", () => ({
  usePtyTerminal: () => ({
    attach: vi.fn(() => () => {}),
    notify: vi.fn(),
    clear: vi.fn(),
    syncTheme: vi.fn(),
    tabs: [{ id: 1, label: "daimon", folder: "" }],
    activeId: 1,
    addTab: vi.fn(),
    selectTab: vi.fn(),
    showPort: vi.fn(() => false),
    closeTab: vi.fn(),
  }),
}));

// Las etiquetas del selector se leen del host: acá no importan y no hay red.
vi.mock("../hooks/useModelTags", () => ({
  useModelTags: () => ({ tags: null, error: null, refresh: () => {} }),
}));

// El Resumen lee el diff y la rama por su cuenta: sin red en el test.
vi.mock("../hooks/useRunDiff", () => ({
  useRunDiff: () => {
    return { files: [], status: "", checksum: "del-panel", loading: false, error: null };
  },
}));
vi.mock("../hooks/useCurrentBranch", () => ({
  useCurrentBranch: (enabled: boolean) => (enabled ? "main" : null),
}));

// Ancho de escritorio salvo donde un test lo achica: el Resumen va en su columna.

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
beforeEach(() => {
  localStorage.clear();
  Object.assign(keys, { names: [], error: null, enabled: [] });
  Object.assign(size, { width: 1120, height: 780 });
  Object.assign(seen, { terminalMounts: 0, browserSlot: undefined });
});
afterEach(cleanup);

const COLOR = "#2fbf8f";
const panel = (argosColor: string | null) => (
  <EditorPanel
    models={[]} modelId="" onSelectModel={() => {}} modelMode="local" onModeChange={() => {}}
    activeRun={null} initialPanes={[]} argosColor={argosColor}
  />
);
const cube = (label: string) => screen.getByRole("button", { name: label });
const cubes = () => [...document.querySelectorAll("[data-argos-cube]")].map((el) => el.getAttribute("data-argos-cube"));
const shown = () => screen.queryAllByRole("tabpanel").map((el) => el.getAttribute("aria-label"));

describe("EditorPanel · modo Argos", () => {
  it("cada panel es un cubo con su cable, y la barra no repite sus íconos", () => {
    render(panel(COLOR));
    expect(cubes().sort()).toEqual(["browser", "diff", "folder", "git", "summary", "terminal", "vault"]);
    expect(document.querySelectorAll("[data-argos-cable]")).toHaveLength(7);
    expect(document.querySelector("[data-pane-toggle]")).toBeNull();
  });

  it("un cubo se abre en pantalla con el cable prendido, y al cerrarla vuelve a cubo", () => {
    render(panel(COLOR));
    fireEvent.click(cube("Abrir Cambios"));
    expect(shown()).toEqual(["Cambios"]);
    expect(screen.getByTestId("diff")).toBeTruthy();
    expect(cubes()).not.toContain("diff");
    expect(document.querySelector('[data-argos-cable="diff"]')?.hasAttribute("data-on")).toBe(true);
    fireEvent.click(cube("Cerrar Cambios"));
    expect(shown()).toEqual([]);
    expect(cubes()).toContain("diff");
  });

  it("entrar y salir del modo no reinicia la Terminal ni desmonta la charla", () => {
    const { rerender } = render(panel(COLOR));
    fireEvent.click(cube("Abrir Terminal"));
    const chat = document.querySelector("[data-code-chat]");
    rerender(panel(null));
    expect(cubes()).toEqual([]);
    expect(screen.getByTestId("terminal")).toBeTruthy();
    rerender(panel(COLOR));
    expect(seen.terminalMounts).toBe(1);
    expect(document.querySelector("[data-code-chat]")).toBe(chat);
  });

  it("la que no entra queda viva detrás de su cubo, y tocarlo la trae", () => {
    render(panel(COLOR));
    for (const name of ["Terminal", "Cambios", "Git"]) fireEvent.click(cube(`Abrir ${name}`));
    expect(shown().sort()).toEqual(["Cambios", "Git"]);
    expect(screen.getByTestId("terminal")).toBeTruthy();
    fireEvent.click(cube("Traer Terminal"));
    expect(shown()).toContain("Terminal");
    expect(seen.terminalMounts).toBe(1);
  });

  it("la Terminal y el Navegador ya se presentan con su pestaña: el encabezado no repite el ícono", () => {
    render(panel(COLOR));
    for (const name of ["Terminal", "Navegador", "Cambios"]) fireEvent.click(cube(`Abrir ${name}`));
    const icons = (name: string) => screen.getByRole("tabpanel", { name }).querySelectorAll("[data-pane-icon]").length;
    expect([icons("Terminal"), icons("Navegador"), icons("Cambios")]).toEqual([0, 0, 1]);
  });

  it("el Resumen también es una pantalla, con el mismo lugar que las otras", () => {
    render(panel(COLOR));
    fireEvent.click(cube("Abrir Resumen"));
    expect(shown()).toEqual(["Resumen"]);
    expect(screen.getAllByTestId("summary")).toHaveLength(1);
  });

  it("el Resumen que quedó atrás también vuelve al tocar su cubo", () => {
    render(panel(COLOR));
    for (const name of ["Resumen", "Navegador", "Carpeta"]) fireEvent.click(cube(`Abrir ${name}`));
    expect(shown()).not.toContain("Resumen");
    fireEvent.click(cube("Traer Resumen"));
    expect(shown()).toContain("Resumen");
  });

  it("la luz corre por los cables sólo mientras la sesión trabaja", () => {
    const run = { id: "r1", sessionId: "s", objective: "x", status: "running", createdAt: 0, updatedAt: 0, tasks: [] } as unknown as AgentRunSummary;
    const { rerender } = render(<EditorPanel {...panel(COLOR).props} activeRun={run} />);
    fireEvent.click(cube("Abrir Cambios"));
    expect(document.querySelectorAll(".argos-pulse")).toHaveLength(1);
    rerender(<EditorPanel {...panel(COLOR).props} activeRun={{ ...run, status: "completed" } as AgentRunSummary} />);
    expect(document.querySelectorAll(".argos-pulse")).toHaveLength(0);
  });

  it("el botón de un archivo lo abre en su ventana, del color de los cables, sin tapar la Carpeta", () => {
    const { rerender } = render(panel(COLOR));
    fireEvent.click(cube("Abrir Carpeta"));
    fireEvent.click(cube("Abrir Navegador"));
    const open = cube("Abrir precios.py en una ventana");
    expect(open.style.color).toBe("rgb(47, 191, 143)");
    fireEvent.click(open);
    expect(shown().sort()).toEqual(["Carpeta", "Editor"]);
    expect(screen.getByTestId("files").textContent).toBe("precios.py");
    rerender(panel(null));
    expect(screen.queryByRole("button", { name: "Abrir precios.py en una ventana", hidden: true })).toBeNull();
  });

  it("tirar del borde agranda la pantalla, se recuerda, y el doble clic lo deja como estaba", () => {
    size.width = 1600;
    const view = render(panel(COLOR));
    fireEvent.click(cube("Abrir Navegador"));
    const width = () => parseFloat(screen.getByRole("tabpanel", { name: "Navegador" }).style.width);
    const before = width();
    const edge = () => document.querySelector('[data-argos-handle="right"]')!;
    const capture = vi.fn();
    HTMLElement.prototype.setPointerCapture = capture;
    fireEvent(edge(), new MouseEvent("pointerdown", { bubbles: true, clientX: 800, button: 0 }));
    expect(capture).toHaveBeenCalledOnce();
    fireEvent(window, new MouseEvent("pointermove", { clientX: 700 }));
    fireEvent(window, new MouseEvent("pointerup"));
    expect(width()).toBeCloseTo(before + 100);
    fireEvent(window, new MouseEvent("pointermove", { clientX: 500 }));
    expect(width()).toBeCloseTo(before + 100);
    view.unmount();
    render(panel(COLOR));
    fireEvent.click(cube("Abrir Navegador"));
    expect(width()).toBeCloseTo(before + 100);
    fireEvent.doubleClick(edge());
    expect(width()).toBeCloseTo(before);
  });

  it("una clave que pide el agente hace latir la Bóveda y se pone desde la respuesta; guardada, deja de pedirla", async () => {
    const task = { id: "t", title: "t", agentId: "claude", status: "completed", output: "Me falta [[clave:STRIPE_KEY]].", dependsOn: [], steps: [], updatedAt: 0 };
    // Pide el que programa y cierra el que revisa: el pedido no puede perderse por eso.
    const review = { ...task, id: "r", agentId: "native-reviewer", output: "Todo en orden." };
    const run = { id: "r1", sessionId: "s", objective: "x", status: "completed", createdAt: 0, updatedAt: 0, tasks: [] } as unknown as AgentRunSummary;
    const asking = <EditorPanel {...panel(COLOR).props} activeRun={run} runTasks={[task, review] as never} />;
    const { rerender } = render(asking);
    expect(cube("Abrir Bóveda: piden STRIPE_KEY").className).toContain("argos-asks");
    expect(document.querySelector("[data-agent-answer]")!.textContent).toBe("Todo en orden.");
    fireEvent.click(cube("Poner STRIPE_KEY"));
    expect(shown()).toEqual(["Bóveda"]);
    fireEvent.change(screen.getByLabelText("Valor de STRIPE_KEY"), { target: { value: "x" } });
    fireEvent.click(cube("Guardar"));
    await waitFor(() => expect(document.querySelector<HTMLTextAreaElement>("[data-code-chat] textarea")!.value).toBe("Ya está STRIPE_KEY en la bóveda, seguí."));
    // Una bóveda que no se pudo leer no hace desaparecer el pedido.
    Object.assign(keys, { names: null, error: "La bóveda está cerrada." });
    rerender(<EditorPanel {...asking.props} />);
    expect(cube("Poner STRIPE_KEY")).toBeTruthy();
    Object.assign(keys, { names: ["STRIPE_KEY"], error: null });
    rerender(<EditorPanel {...asking.props} />);
    expect(screen.queryByRole("button", { name: "Poner STRIPE_KEY" })).toBeNull();
  });

  it("fuera del tablero no se piden las claves del proyecto si nadie las usa", () => {
    render(panel(null));
    expect(keys.enabled.every((enabled) => !enabled)).toBe(true);
    expect(document.querySelector('[data-pane-toggle="vault"]')).toBeNull();
  });

  it("a pantalla completa ocupa todo el Editor y Escape vuelve al tablero", () => {
    render(panel(COLOR));
    fireEvent.click(cube("Abrir Carpeta"));
    fireEvent.click(cube("Ver Carpeta a pantalla completa"));
    expect(screen.getByRole("tabpanel", { name: "Carpeta" }).style.width).toBe("1120px");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.getByRole("tabpanel", { name: "Carpeta" }).style.width).not.toBe("1120px");
  });

  it("abrir otro desde una pantalla completa lo muestra en ese lugar, no escondido atrás", () => {
    render(panel(COLOR));
    fireEvent.click(cube("Abrir Resumen"));
    fireEvent.click(cube("Ver Resumen a pantalla completa"));
    fireEvent.click(screen.getByTestId("summary"));
    expect(screen.getByRole("tabpanel", { name: "Cambios" }).style.width).toBe("1120px");
  });

  it("cerrada a pantalla completa, vuelve a abrirse en el tablero", () => {
    render(panel(COLOR));
    fireEvent.click(cube("Abrir Cambios"));
    fireEvent.click(cube("Ver Cambios a pantalla completa"));
    fireEvent.click(cube("Cerrar Cambios"));
    fireEvent.click(cube("Abrir Cambios"));
    expect(screen.getByRole("tabpanel", { name: "Cambios" }).style.width).not.toBe("1120px");
  });

  it("lo tapado por una pantalla completa no se alcanza con el teclado", () => {
    render(panel(COLOR));
    fireEvent.click(cube("Abrir Git"));
    fireEvent.click(cube("Abrir Cambios"));
    fireEvent.click(cube("Ver Cambios a pantalla completa"));
    expect(document.querySelector('[role="tabpanel"][aria-label="Git"]')?.hasAttribute("inert")).toBe(true);
    expect(document.querySelector("[data-code-chat]")?.hasAttribute("inert")).toBe(true);
    expect(document.querySelector('[role="tabpanel"][aria-label="Cambios"]')?.hasAttribute("inert")).toBe(false);
  });

  it("en la Terminal a pantalla completa, Escape es de lo que está corriendo", () => {
    render(panel(COLOR));
    fireEvent.click(cube("Abrir Terminal"));
    fireEvent.click(cube("Ver Terminal a pantalla completa"));
    fireEvent.keyDown(screen.getByTestId("terminal"), { key: "Escape" });
    expect(screen.getByRole("tabpanel", { name: "Terminal" }).style.width).toBe("1120px");
  });

  it("el Navegador nativo se esconde detrás de otra pantalla completa: iría encima", () => {
    render(panel(COLOR));
    fireEvent.click(cube("Abrir Navegador"));
    fireEvent.click(cube("Abrir Cambios"));
    expect(within(screen.getByRole("tabpanel", { name: "Navegador" })).getByTestId("browser")).toBeTruthy();
    expect(seen.browserSlot).toBeInstanceOf(HTMLElement);
    fireEvent.click(cube("Ver Cambios a pantalla completa"));
    expect(seen.browserSlot).toBeNull();
    fireEvent.click(cube("Volver al tablero"));
    expect(seen.browserSlot).toBeInstanceOf(HTMLElement);
  });

  it("sin ancho para el tablero queda la vista de siempre", () => {
    size.width = 700;
    render(panel(COLOR));
    expect(cubes()).toEqual([]);
    expect(document.querySelector('[data-pane-toggle="terminal"]')).toBeTruthy();
  });

  describe("el nodo de Daimon", () => {
    const daimon = { out: false, streaming: "", onSend: async () => "", onToggleOut: () => {}, asking: [], onGo: () => {} };
    const withDaimon = (out = false) => <EditorPanel {...panel(COLOR).props} argosDaimon={{ ...daimon, out }} />;
    const height = (label: string) => parseFloat(screen.getByRole("tabpanel", { name: label }).closest<HTMLElement>("[style*='height']")!.style.height);

    it("al abrirlo el Navegador le hace lugar, y cerrado o suelto lo recupera", () => {
      const { rerender } = render(withDaimon());
      fireEvent.click(cube("Abrir Navegador"));
      const before = height("Navegador");
      fireEvent.click(cube("Abrir a Daimon"));
      const during = height("Navegador");
      expect(during).toBeLessThan(before);
      rerender(withDaimon(true));
      expect(height("Navegador")).toBe(before);
      expect(document.querySelector("[data-argos-daimon-block]")).toBeNull();
      rerender(withDaimon());
      expect(document.querySelector("[data-argos-daimon]")!.getAttribute("data-argos-daimon")).toBe("idle");
    });

    it("con una pantalla completa no se lo ve, y fuera de Argos tampoco", () => {
      const { rerender } = render(withDaimon());
      fireEvent.click(cube("Abrir Cambios"));
      expect(document.querySelector("[data-argos-daimon]")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: /pantalla completa/i }));
      expect(document.querySelector("[data-argos-daimon]")).toBeNull();
      rerender(<EditorPanel {...panel(null).props} argosDaimon={daimon} />);
      expect(document.querySelector("[data-argos-daimon]")).toBeNull();
    });
  });
});
