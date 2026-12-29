// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { act, cleanup, fireEvent, render as renderRaw, screen } from "@testing-library/react";

import type { AgentRunSummary } from "@daimon/core";
import { EditorPanel } from "./EditorPanel";


const render = renderRaw;


/**
 * PaneStackView es el único eslabón real que le pasa `runId`/`runLive`/
 * `onDiffReviewed` a DiffPane; acá sólo importa que EditorPanel calcula bien
 * esos tres valores, no cómo se dibuja cada ventana (ChatPanel-style: se
 * mockean las tres, igual que PaneStackView.test.tsx mockea Browser/Terminal/
 * Files/Diff).
 */
const capturedProps = vi.hoisted(() => ({
  runId: undefined as string | null | undefined,
  runLive: undefined as boolean | undefined,
  onDiffReviewed: undefined as ((checksum: string) => void) | undefined,
  reviewedChecksum: undefined as string | null | undefined,
  openPanes: [] as string[],
  folder: undefined as { onOpenLocalFolder: () => void; onOpenFile: (path: string) => void } | undefined,
  openFilePath: undefined as string | null | undefined,
  openedFolder: null as { id: string; name: string } | null,
  onClosePane: undefined as ((pane: string) => void) | undefined,
  diffRunIds: [] as (string | null)[],
  diff: undefined as { checksum: string } | undefined,
  summary: undefined as { onOpenDiff: () => void; branch: string | null; workspaceLabel?: string } | undefined,
  git: undefined as { repo: string } | undefined,
}));

// La app de escritorio y su selector nativo de carpetas, a mano en cada test.
const desktop = vi.hoisted(() => ({ tauri: false, picked: null as string | null, pickCalls: 0 }));
vi.mock("../app/embeddedBrowser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../app/embeddedBrowser")>()),
  isTauriRuntime: () => desktop.tauri,
}));
vi.mock("../app/workFolder", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../app/workFolder")>()),
  pickWorkFolder: async () => {
    desktop.pickCalls += 1;
    return desktop.picked;
  },
}));
// El árbol de una carpeta de afuera lo pide al host: sin red en el test.
const externalRoots = vi.hoisted(() => [] as (string | null)[]);
vi.mock("../hooks/useExternalWorkspaceFiles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../hooks/useExternalWorkspaceFiles")>()),
  useExternalWorkspaceFiles: (root: string | null) => {
    externalRoots.push(root);
    return { files: [], loaded: true, loadError: null, refresh: async () => {}, readFile: async () => "", writeFile: async () => {} };
  },
}));

vi.mock("./editor/PaneStackView", () => ({
  PANE_META: {
    summary: { label: "Resumen", icon: null },
    browser: { label: "Navegador", icon: null },
    terminal: { label: "Terminal", icon: null },
    files: { label: "Archivos", icon: null },
    diff: { label: "Cambios", icon: null },
    folder: { label: "Carpeta", icon: null },
    git: { label: "Git", icon: null },
  },
  PaneStackView: (props: {
    runId: string | null;
    runLive: boolean;
    onDiffReviewed?: (checksum: string) => void;
    reviewedChecksum?: string | null;
    diff?: { checksum: string };
    openPanes: string[];
    onClosePane: (pane: string) => void;
    summary: { onOpenDiff: () => void; branch: string | null };
    folder: { onOpenLocalFolder: () => void; onOpenFile: (path: string) => void };
    git: { repo: string };
    openFilePath: string | null;
  }) => {
    capturedProps.git = props.git;
    capturedProps.folder = props.folder;
    capturedProps.openFilePath = props.openFilePath;
    capturedProps.openPanes = props.openPanes;
    capturedProps.onClosePane = props.onClosePane;
    capturedProps.summary = props.summary;
    capturedProps.runId = props.runId;
    capturedProps.runLive = props.runLive;
    capturedProps.onDiffReviewed = props.onDiffReviewed;
    capturedProps.reviewedChecksum = props.reviewedChecksum;
    capturedProps.diff = props.diff;
    return <div data-testid="pane-stack" />;
  },
}));

// El Resumen tiene su columna (o su desplegable) fuera de la pila: se reemplaza para leer lo que recibe.
vi.mock("./editor/SummaryPane", () => ({
  SummaryPane: (props: { onOpenDiff: () => void; branch: string | null; workspaceLabel?: string }) => {
    capturedProps.summary = props;
    return <div data-testid="summary-pane" />;
  },
}));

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
    open: vi.fn(async () => capturedProps.openedFolder),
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
  useRunDiff: (runId: string | null) => {
    capturedProps.diffRunIds.push(runId);
    return { files: [], status: "", checksum: "del-panel", loading: false, error: null };
  },
}));
vi.mock("../hooks/useCurrentBranch", () => ({
  useCurrentBranch: (enabled: boolean) => (enabled ? "main" : null),
}));

// Ancho de escritorio salvo donde un test lo achica: el Resumen va en su columna.
const viewport = vi.hoisted(() => ({ wide: true }));
const column = vi.hoisted(() => ({ width: null as number | null }));
vi.mock("../hooks/useElementWidth", () => ({ useElementWidth: () => column.width, useElementHeight: () => null }));
vi.mock("../hooks/useMediaQuery", () => ({
  useMediaQuery: () => viewport.wide,
}));

beforeAll(() => {
  // jsdom no trae `matchMedia`; useSplitPane no lo usa pero otros hijos
  // reales del árbol (p. ej. ComposerShell) pueden consultarlo al montarse.
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  cleanup();
  capturedProps.runId = undefined;
  capturedProps.runLive = undefined;
  capturedProps.onDiffReviewed = undefined;
  capturedProps.diffRunIds = [];
  localStorage.clear();
});

function baseRun(overrides: Partial<AgentRunSummary> = {}): AgentRunSummary {
  return {
    id: "run_1",
    sessionId: "ses_1",
    objective: "Corregir parser",
    surface: "editor",
    workspace: "repos/demo",
    mode: "team",
    status: "running",
    createdAt: 0,
    updatedAt: 0,
    tasks: [],
    ...overrides,
  };
}

function renderPanel(props: { activeRun: AgentRunSummary | null; onDiffReviewed?: (checksum: string) => void }) {
  render(
    <EditorPanel
      models={[]}
      modelId=""
      onSelectModel={() => {}}
      modelMode="local"
      onModeChange={() => {}}
      activeRun={props.activeRun}
      onDiffReviewed={props.onDiffReviewed}
    />,
  );
}

// «cuando está minimizado debe ir debajo del input, no arriba».
describe("EditorPanel · el badge de las tareas", () => {
  const tasks = [
    { id: "t1", runId: "run_1", title: "Investigar", agentId: "a", status: "completed", dependsOn: [], writeScopes: [], mandatory: true },
    { id: "t2", runId: "run_1", title: "Implementar y probar", agentId: "a", status: "running", dependsOn: [], writeScopes: [], mandatory: true },
  ] as unknown as AgentRunSummary["tasks"];
  const after = (first: Element, second: Element) =>
    Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

  it("cerrado va debajo del cuadro; sin lugar al costado, se abre arriba y el badge se va", () => {
    viewport.wide = false;
    onTestFinished(() => {
      viewport.wide = true;
    });
    renderPanel({ activeRun: baseRun({ tasks }) });
    const input = screen.getByRole("textbox");
    const badge = document.querySelector("[data-run-badge]")!;
    expect(badge.querySelector("[data-count]")?.textContent).toBe("2/2");
    expect(after(input, badge)).toBe(true);
    expect(document.querySelector("[data-run-banner]")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Ver las tareas" }));
    const box = document.querySelector("[data-run-banner]")!;
    expect(after(box, input)).toBe(true);
    expect(document.querySelector("[data-run-badge]")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Ocultar las tareas" }));
    expect(after(input, document.querySelector("[data-run-badge]")!)).toBe(true);
  });
});

// «el cuadro de tareas no es el último en el editor» — Work ya abría la columna.
describe("EditorPanel · las tareas al costado, como en Work", () => {
  const tasks = [
    { id: "t1", runId: "run_1", title: "Investigar", agentId: "a", status: "completed", dependsOn: [], writeScopes: [], mandatory: true },
    { id: "t2", runId: "run_1", title: "Implementar y probar", agentId: "a", status: "running", dependsOn: [], writeScopes: [], mandatory: true },
  ] as unknown as AgentRunSummary["tasks"];

  it("el badge abre la columna de Tareas y cerrarla la saca", () => {
    renderPanel({ activeRun: baseRun({ tasks }) });
    fireEvent.click(screen.getByRole("button", { name: "Ver las tareas" }));

    const pane = screen.getByRole("complementary", { name: "Tareas en segundo plano" });
    expect(pane.textContent).toContain("En ejecución 1");
    expect(pane.textContent).toContain("Implementar y probar");
    expect(document.querySelector("[data-run-banner]")).toBeNull();
    // Con la columna abierta ella es la vista: ni el recuadro ni el badge repiten la lista.
    expect(screen.queryByRole("button", { name: "Ver las tareas" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Cerrar las tareas" }));
    expect(screen.queryByRole("complementary", { name: "Tareas en segundo plano" })).toBeNull();
    expect(screen.getByRole("button", { name: "Ver las tareas" })).toBeTruthy();
  });

  // «acá falta un botón para agrandar» — con el Resumen abierto se escondía.
  it("si no entran las dos, Tareas toma el lugar del Resumen y al cerrarla vuelve", () => {
    column.width = 900;
    try {
      renderPanel({ activeRun: baseRun({ tasks }) });
      const expand = () => {
        fireEvent.click(screen.getByRole("button", { name: "Ver las tareas" }));
      };
      const pane = (name: string) => screen.queryByRole("complementary", { name });
      expect(pane("Resumen")).not.toBeNull();
      expand();
      expect(pane("Tareas en segundo plano")).not.toBeNull();
      expect(pane("Resumen")).toBeNull();
      expect(screen.getByRole("button", { name: "Resumen" }).getAttribute("aria-pressed")).toBe("false");
      fireEvent.click(screen.getByRole("button", { name: "Cerrar las tareas" }));
      expect(pane("Resumen")).not.toBeNull();

      // El ícono del Resumen también lo devuelve a su lugar.
      expand();
      fireEvent.click(screen.getByRole("button", { name: "Resumen" }));
      expect(pane("Tareas en segundo plano")).toBeNull();
      expect(pane("Resumen")).not.toBeNull();
    } finally {
      column.width = null;
    }
  });

  it("con lugar de sobra se ven las dos columnas", () => {
    column.width = 1400;
    try {
      renderPanel({ activeRun: baseRun({ tasks }) });
      fireEvent.click(screen.getByRole("button", { name: "Ver las tareas" }));
      expect(screen.queryByRole("complementary", { name: "Tareas en segundo plano" })).not.toBeNull();
      expect(screen.queryByRole("complementary", { name: "Resumen" })).not.toBeNull();
    } finally {
      column.width = null;
    }
  });

  it("en una ventana angosta no hay columna: el recuadro sigue arriba del cuadro", () => {
    viewport.wide = false;
    try {
      renderPanel({ activeRun: baseRun({ tasks }) });
      fireEvent.click(screen.getByRole("button", { name: "Ver las tareas" }));
      expect(document.querySelector("[data-run-banner]")).not.toBeNull();
      expect(screen.queryByRole("complementary", { name: "Tareas en segundo plano" })).toBeNull();
    } finally {
      viewport.wide = true;
    }
  });
});

describe("EditorPanel · props que llegan a la ventana de Cambios", () => {
  it("lo que el kernel tiene por revisado llega hasta Cambios", () => {
    render(
      <EditorPanel
        models={[]}
        modelId=""
        onSelectModel={() => {}}
        modelMode="local"
        onModeChange={() => {}}
        activeRun={baseRun({ status: "completed" })}
        reviewedChecksum="abc"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Cambios" }));
    expect(capturedProps.reviewedChecksum).toBe("abc");
  });

  // Si `runLive` estuviera invertido, el panel dejaría de repreguntar el
  // diff durante la ejecución y sólo se rompería A2 — invisiblemente, con
  // toda la suite en verde.
  it("con una ejecución activa pasa su id, runLive=true y el callback de revisión", () => {
    const onDiffReviewed = vi.fn();
    renderPanel({ activeRun: baseRun({ status: "running" }), onDiffReviewed });
    fireEvent.click(screen.getByRole("button", { name: "Cambios" }));

    expect(screen.getByTestId("pane-stack")).toBeTruthy();
    expect(capturedProps.runId).toBe("run_1");
    expect(capturedProps.runLive).toBe(true);
    // Lo envuelve (EditorPanel se entera para sugerir integrar), pero le llega igual.
    capturedProps.onDiffReviewed?.("abc");
    expect(onDiffReviewed).toHaveBeenCalledWith("abc");
  });

  it("con una ejecución terminada pasa su id y runLive=false, sin seguir poleteando", () => {
    renderPanel({ activeRun: baseRun({ status: "completed" }) });
    fireEvent.click(screen.getByRole("button", { name: "Cambios" }));

    expect(capturedProps.runId).toBe("run_1");
    expect(capturedProps.runLive).toBe(false);
  });

  it("sin ejecución activa no pasa runId", () => {
    renderPanel({ activeRun: null });
    fireEvent.click(screen.getByRole("button", { name: "Cambios" }));

    expect(capturedProps.runId).toBeNull();
    expect(capturedProps.runLive).toBe(false);
  });
});

describe("EditorPanel · el Resumen", () => {
  it("al abrir Código se ve el Resumen, sin pestaña ni columna de paneles", () => {
    renderPanel({ activeRun: null });

    expect(screen.getByTestId("summary-pane")).toBeTruthy();
    expect(screen.queryByTestId("pane-stack")).toBeNull();
    expect(screen.queryByRole("tab", { name: /Resumen/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Resumen" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("Cambios del Resumen abre la ventana de diff", () => {
    renderPanel({ activeRun: baseRun() });

    act(() => capturedProps.summary?.onOpenDiff());

    expect(capturedProps.openPanes).toContain("diff");
  });

  it("en un repo clonado no muestra la rama del repo de Daimon", () => {
    localStorage.setItem("daimon.workspace.scope", "repos/demo");
    renderPanel({ activeRun: null });

    expect(capturedProps.summary?.branch).toBeNull();
  });

  it("en el repo de Daimon muestra su rama", () => {
    renderPanel({ activeRun: null });

    expect(capturedProps.summary?.branch).toBe("main");
  });
});

describe("EditorPanel · el Resumen no consulta el diff si no se ve", () => {
  it("con el Resumen abierto lee el diff de la corrida; cerrado deja de pedirlo", () => {
    renderPanel({ activeRun: baseRun({ status: "running" }) });
    expect(capturedProps.diffRunIds.at(-1)).toBe("run_1");

    fireEvent.click(screen.getByRole("button", { name: "Resumen" }));

    // Cerrado, el Resumen deja de pedir el diff.
    expect(screen.queryByTestId("summary-pane")).toBeNull();
    expect(capturedProps.diffRunIds.at(-1)).toBeNull();
  });

  it("con sólo Cambios abierto lo pide el panel, una vez, y se lo pasa a Cambios", () => {
    renderPanel({ activeRun: baseRun({ status: "running" }) });
    fireEvent.click(screen.getByRole("button", { name: "Cambios" }));
    fireEvent.click(screen.getByRole("button", { name: "Resumen" }));
    expect(capturedProps.openPanes).toEqual(["diff"]);
    expect(capturedProps.diffRunIds.at(-1)).toBe("run_1");
    expect(capturedProps.diff?.checksum).toBe("del-panel");
  });
});

describe("EditorPanel · fondo de la conversación", () => {
  it("la conversación usa el fondo del chat", () => {
    const { container } = renderRaw(
      <EditorPanel models={[]} modelId="" onSelectModel={() => {}} modelMode="local" onModeChange={() => {}} activeRun={null} />
    );
    const chat = container.querySelector("[data-code-chat]");
    expect(chat).not.toBeNull();
    expect(chat!.className).toContain("bg-(--ed-chat-bg)");
  });
});

describe("EditorPanel · la barra del chat", () => {
  it("el Resumen se cierra con su ícono, y otro ícono trae la columna de paneles", () => {
    renderPanel({ activeRun: null });
    expect(screen.getByTestId("summary-pane")).toBeTruthy();
    expect(screen.queryByTestId("pane-stack")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Resumen" }));
    expect(screen.queryByTestId("summary-pane")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Carpeta" }));
    expect(screen.getByTestId("pane-stack")).toBeTruthy();
    expect(capturedProps.openPanes).toEqual(["folder"]);
  });

  it("muestra el nombre de la sesión", () => {
    render(
      <EditorPanel models={[]} modelId="" onSelectModel={() => {}} modelMode="local" onModeChange={() => {}} activeRun={null} sessionTitle="Arreglar el ruteo" />,
    );
    expect(screen.getByText("Arreglar el ruteo")).toBeTruthy();
  });
});

describe("EditorPanel · abrir una carpeta local", () => {
  it("abre el panel Carpeta, donde está el árbol, no el Editor vacío", async () => {
    capturedProps.openedFolder = { id: "local:abc", name: "mi-proyecto" };
    try {
      renderPanel({ activeRun: null });
      fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
      await act(async () => capturedProps.folder?.onOpenLocalFolder());
      expect(capturedProps.openPanes).toContain("folder");
      expect(capturedProps.openPanes).not.toContain("files");
    } finally {
      capturedProps.openedFolder = null;
    }
  });

  it("en la app de escritorio usa el selector nativo, y Entorno dice la carpeta elegida sin la rama de Daimon", async () => {
    Object.assign(desktop, { tauri: true, picked: "/home/ana/Documentos/tienda", pickCalls: 0 });
    try {
      renderPanel({ activeRun: null });
      fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
      await act(async () => capturedProps.folder?.onOpenLocalFolder());
      expect(desktop.pickCalls).toBe(1);
      expect(capturedProps.openPanes).toContain("folder");
      expect(externalRoots.at(-1)).toBe("/home/ana/Documentos/tienda");
      expect(capturedProps.summary?.workspaceLabel).toBe("tienda");
      expect(capturedProps.git?.repo).toBe("tienda");
      expect(capturedProps.summary?.branch).toBeNull();
    } finally {
      Object.assign(desktop, { tauri: false, picked: null });
    }
  });

  it("si se cancela el selector nativo, no cambia de carpeta", async () => {
    Object.assign(desktop, { tauri: true, picked: null, pickCalls: 0 });
    try {
      renderPanel({ activeRun: null });
      fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
      await act(async () => capturedProps.folder?.onOpenLocalFolder());
      expect(desktop.pickCalls).toBe(1);
      expect(externalRoots.at(-1)).toBeNull();
      expect(capturedProps.summary?.branch).toBe("main");
    } finally {
      desktop.tauri = false;
    }
  });
});

describe("EditorPanel · Carpeta abre el archivo en el Editor", () => {
  it("elegir un archivo en Carpeta abre el Editor con ese archivo", () => {
    renderPanel({ activeRun: null });
    fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
    act(() => capturedProps.folder?.onOpenFile("src/parser.ts"));
    expect(capturedProps.openFilePath).toBe("src/parser.ts");
    expect(capturedProps.openPanes).toContain("files");
  });
});

describe("EditorPanel · el Navegador es uno solo en la ventana", () => {
  it("abrir el Navegador avisa que lo toma", () => {
    const onClaimBrowser = vi.fn();
    render(
      <EditorPanel models={[]} modelId="" onSelectModel={() => {}} modelMode="local" onModeChange={() => {}} activeRun={null} onClaimBrowser={onClaimBrowser} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Navegador" }));
    expect(onClaimBrowser).toHaveBeenCalledOnce();
    expect(capturedProps.openPanes).toContain("browser");
  });

  it("si otro chat toma el Navegador, éste lo cierra", () => {
    const props = { models: [], modelId: "", onSelectModel: () => {}, modelMode: "local" as const, onModeChange: () => {}, activeRun: null };
    const { rerender } = render(<EditorPanel {...props} browserAllowed />);
    fireEvent.click(screen.getByRole("button", { name: "Navegador" }));
    expect(capturedProps.openPanes).toContain("browser");

    rerender(<EditorPanel {...props} browserAllowed={false} />);
    // Era la única pestaña: se va con su columna.
    expect(screen.queryByTestId("pane-stack")).toBeNull();
  });
});

describe("EditorPanel · la corrida sin tarjeta, con sugerencias en el cuadro", () => {
  function renderWith(extra: Partial<React.ComponentProps<typeof EditorPanel>>) {
    const onAgentCommand = vi.fn(async () => "Integrado en main.");
    const onStartTeam = vi.fn(async () => {});
    const view = render(
      <EditorPanel
        models={[]}
        modelId=""
        onSelectModel={() => {}}
        modelMode="local"
        onModeChange={() => {}}
        onAgentCommand={onAgentCommand}
        onStartTeam={onStartTeam}
        {...extra}
      />,
    );
    // Vuelve a dibujar el panel como lo haría ShellViews con el kernel cambiado.
    const update = (more: Partial<React.ComponentProps<typeof EditorPanel>>) =>
      view.rerender(
        <EditorPanel
          models={[]}
          modelId=""
          onSelectModel={() => {}}
          modelMode="local"
          onModeChange={() => {}}
          onAgentCommand={onAgentCommand}
          onStartTeam={onStartTeam}
          {...extra}
          {...more}
        />,
      );
    return { onAgentCommand, onStartTeam, update };
  }

  it("el chat de Código no muestra la tarjeta de la corrida", () => {
    renderWith({ activeRun: baseRun({ status: "completed" }) });
    expect(screen.queryByRole("region", { name: "Ejecución del equipo" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Finalizar" })).toBeNull();
  });

  it("un pedido de permiso sigue en el chat y se contesta ahí", async () => {
    const approval = { id: "ap_1", actionType: "plan:approve", payload: { plan: "1. Hacer" }, rationale: "", status: "pending" };
    const { onAgentCommand } = renderWith({
      activeRun: baseRun({ status: "waiting_approval" }),
      pendingApprovals: [approval] as unknown as React.ComponentProps<typeof EditorPanel>["pendingApprovals"],
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Aprobar plan" }));
    });
    expect(onAgentCommand).toHaveBeenCalledWith({ name: "approve", argument: "ap_1" });
  });

  // 20/11/2026, en la ventana real: «Aprobado.» seguía en el cuadro con el pedido siguiente a la
  // vista y con la corrida ya terminada. Es un acuse, no un estado.
  it("el acuse de aprobar se va solo a los pocos segundos", async () => {
    vi.useFakeTimers();
    try {
      const approval = { id: "ap_1", actionType: "plan:approve", payload: { plan: "1. Hacer" }, rationale: "", status: "pending" };
      const { onAgentCommand } = renderWith({
        activeRun: baseRun({ status: "waiting_approval" }),
        pendingApprovals: [approval] as unknown as React.ComponentProps<typeof EditorPanel>["pendingApprovals"],
      });
      onAgentCommand.mockResolvedValueOnce("Aprobado.");
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Aprobar plan" }));
      });
      expect(screen.getByText("Aprobado.")).toBeTruthy();
      act(() => {
        vi.advanceTimersByTime(3900);
      });
      expect(screen.getByText("Aprobado.")).toBeTruthy();
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(screen.queryByText("Aprobado.")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("si aprobar falla, el motivo no se va solo", async () => {
    vi.useFakeTimers();
    try {
      const approval = { id: "ap_1", actionType: "plan:approve", payload: { plan: "1. Hacer" }, rationale: "", status: "pending" };
      const { onAgentCommand } = renderWith({
        activeRun: baseRun({ status: "waiting_approval" }),
        pendingApprovals: [approval] as unknown as React.ComponentProps<typeof EditorPanel>["pendingApprovals"],
      });
      onAgentCommand.mockRejectedValueOnce(new Error("Esto se aprueba desde la app de escritorio."));
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Aprobar plan" }));
      });
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.getByText("Esto se aprueba desde la app de escritorio.")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("con cambios sin revisar, Tab y Enter abren Cambios; ya revisados, integran sin arrancar otra corrida", async () => {
    const { onAgentCommand, onStartTeam, update } = renderWith({
      activeRun: baseRun({ status: "completed" }),
      artifacts: [{ id: "a1", kind: "code-diff", name: "Diff", checksum: "x" }] as unknown as React.ComponentProps<typeof EditorPanel>["artifacts"],
      onDiffReviewed: () => {},
    });
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(input.placeholder).toContain("Revisar los cambios");
    fireEvent.keyDown(input, { key: "Tab" });
    await act(async () => {
      fireEvent.submit(input.closest("form")!);
    });
    expect(capturedProps.openPanes).toContain("diff");
    expect(onAgentCommand).not.toHaveBeenCalled();

    // La persona lo marcó en Cambios: el kernel lo tiene por revisado.
    update({ reviewedChecksum: "x" });
    expect(input.placeholder).toContain("Integrar los cambios");
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input.value).toBe("Integrar los cambios");
    await act(async () => {
      fireEvent.submit(input.closest("form")!);
    });
    expect(onAgentCommand).toHaveBeenCalledWith({ name: "finish", argument: "" });
    expect(onStartTeam).not.toHaveBeenCalled();
    // Integrado: no se vuelve a sugerir (la foto de una corrida terminada no se repregunta).
    expect(input.placeholder).not.toContain("Integrar");
  });

  it("si se cambia el texto aceptado, se manda como un pedido normal", async () => {
    const { onAgentCommand, onStartTeam } = renderWith({
      activeRun: baseRun({ status: "completed" }),
      artifacts: [{ id: "a1", kind: "code-diff", name: "Diff", checksum: "x" }] as unknown as React.ComponentProps<typeof EditorPanel>["artifacts"],
    });
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.keyDown(input, { key: "Tab" });
    fireEvent.change(input, { target: { value: "Integrar los cambios y agregá un test" } });
    await act(async () => {
      fireEvent.submit(input.closest("form")!);
    });
    expect(onAgentCommand).not.toHaveBeenCalledWith({ name: "finish", argument: "" });
    expect(onStartTeam).toHaveBeenCalled();
  });
});

describe("EditorPanel · la barra de íconos sigue al panel", () => {
  it("los íconos quedan en el chat; cada panel abierto es una pestaña con su ✕ (17/12)", () => {
    render(
      <EditorPanel models={[]} modelId="" onSelectModel={() => {}} modelMode="local" onModeChange={() => {}} activeRun={null} />,
    );
    const chat = document.querySelector("[data-code-chat]")!;
    // Al montar arranca con el Resumen abierto: su ícono está en el chat, elegido, y no es pestaña
    // (la pestaña repetía su ícono y su nombre).
    const resumen = screen.getByRole("button", { name: "Resumen" });
    expect(chat.contains(resumen)).toBe(true);
    expect(resumen.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("tab", { name: /Resumen/ })).toBeNull();

    // Abrir la Terminal la pone al frente con sus propias pestañas, una por terminal, y sin repetir
    // «Terminal» arriba; el Resumen sigue abierto y elegido, aparte.
    fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
    // (Las de cada terminal las dibuja TerminalView en el encabezado: ver TerminalView.test.tsx.)
    expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull();
    expect(screen.getByRole("button", { name: "Resumen" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("summary-pane")).toBeTruthy();

    // Otro ícono cambia el panel al frente, y su nombre.
    fireEvent.click(screen.getByRole("button", { name: "Carpeta" }));
    expect(screen.getByRole("tab", { name: "Carpeta" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Terminal" }).getAttribute("aria-selected")).toBe("false");

    // Un toque en el ícono del Resumen lo cierra; los paneles siguen.
    fireEvent.click(screen.getByRole("button", { name: "Resumen" }));
    expect(screen.queryByTestId("summary-pane")).toBeNull();

    // La × cierra el panel al frente y queda el otro; con el último se va la columna.
    fireEvent.click(screen.getByRole("button", { name: "Cerrar Carpeta" }));
    expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull();
    // La × de la única terminal (en TerminalView) cierra el panel.
    act(() => capturedProps.onClosePane!("terminal"));
    expect(document.querySelector("[data-pane-column]")).toBeNull();
  });
});

describe("EditorPanel · el Resumen en una ventana angosta", () => {
  afterEach(() => {
    viewport.wide = true;
  });

  it("no se abre solo: se despliega desde su ícono, y otro toque lo cierra", () => {
    viewport.wide = false;
    renderPanel({ activeRun: null });
    const resumen = screen.getByRole("button", { name: "Resumen" });
    expect(screen.queryByTestId("summary-pane")).toBeNull();
    expect(resumen.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(resumen);
    expect(screen.getByRole("dialog", { name: "Resumen" })).toBeTruthy();
    expect(resumen.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(resumen);
    expect(screen.queryByTestId("summary-pane")).toBeNull();
  });

  it("Cambios desde el desplegable lo cierra y abre la ventana de diff", () => {
    viewport.wide = false;
    renderPanel({ activeRun: baseRun() });
    fireEvent.click(screen.getByRole("button", { name: "Resumen" }));
    act(() => capturedProps.summary?.onOpenDiff());
    expect(screen.queryByTestId("summary-pane")).toBeNull();
    expect(capturedProps.openPanes).toEqual(["diff"]);
  });
});

// 28/12: recién instalado, el Editor arrancaba en la carpeta del programa y el primer pedido fallaba con un error de Git.
describe("EditorPanel · la app instalada, sin carpeta elegida", () => {
  const PLACEHOLDER = "Planeá, construí — / para módulos, @ para contexto";
  const open = () => {
    const onStartTeam = vi.fn(async () => {});
    render(
      <EditorPanel models={[]} modelId="" onSelectModel={() => {}} modelMode="local" onModeChange={() => {}} activeRun={null} onStartTeam={onStartTeam} />,
    );
    const input = screen.getByPlaceholderText(PLACEHOLDER) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "arreglá el login" } });
    return { onStartTeam, input, send: () => act(async () => void fireEvent.keyDown(input, { key: "Enter" })) };
  };
  beforeEach(() => {
    localStorage.clear();
    window.__DAIMON_PORTS__ = { host: 18180 };
    Object.assign(desktop, { tauri: true, picked: null, pickCalls: 0 });
  });
  afterEach(() => {
    delete window.__DAIMON_PORTS__;
    Object.assign(desktop, { tauri: false, picked: null });
    localStorage.clear();
  });

  it("el primer pedido pide la carpeta y sigue en la que se eligió", async () => {
    desktop.picked = "/home/ana/tienda";
    const { onStartTeam, send, input } = open();
    expect(screen.getByRole("button", { name: "Carpeta: Elegir carpeta" })).toBeTruthy();
    await send();
    expect(desktop.pickCalls).toBe(1);
    expect((onStartTeam.mock.calls as unknown[][])[0]!.slice(0, 2)).toEqual(["arreglá el login", "/home/ana/tienda"]);
    expect(input.value).toBe("");
    expect(screen.getByRole("button", { name: "Carpeta: tienda" })).toBeTruthy();
  });

  it("si se cierra sin elegir no se manda nada y lo escrito queda", async () => {
    const { onStartTeam, send, input } = open();
    await send();
    expect(onStartTeam).not.toHaveBeenCalled();
    expect(input.value).toBe("arreglá el login");
    desktop.picked = "/home/ana/tienda";
    await send();
    expect(onStartTeam).toHaveBeenCalledTimes(1);
  });

  it("la carpeta del programa no se ofrece como proyecto", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: "Carpeta: Elegir carpeta" }));
    expect(screen.queryByRole("menuitemradio", { name: /daimon/ })).toBeNull();
    expect(screen.queryByText("daimon")).toBeNull();
    expect(screen.getByText("Abrir carpeta…")).toBeTruthy();
  });

  it("el panel Git no nombra un repo hasta que hay carpeta", async () => {
    desktop.picked = "/home/ana/tienda";
    const { send } = open();
    fireEvent.click(screen.getByRole("button", { name: "Git" }));
    expect(capturedProps.git?.repo).toBe("Sin carpeta");
    await send();
    expect(capturedProps.git?.repo).toBe("tienda");
  });

  it("en el repositorio de Daimon sigue como siempre", async () => {
    delete window.__DAIMON_PORTS__;
    const { onStartTeam, send } = open();
    fireEvent.click(screen.getByRole("button", { name: "Git" }));
    expect(capturedProps.git?.repo).toBe("daimon");
    await send();
    expect(desktop.pickCalls).toBe(0);
    expect((onStartTeam.mock.calls as unknown[][])[0]![1]).toBe("");
  });
});
