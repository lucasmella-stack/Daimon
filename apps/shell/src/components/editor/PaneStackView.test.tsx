// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import type { PtyTerminalApi } from "../../hooks/usePtyTerminal";
import type { WorkspaceFilesApi } from "../../hooks/useWorkspaceFiles";
import { PANE_META, PaneStackView } from "./PaneStackView";
import { PANE_ORDER } from "../../app/paneStack";
import type { SummaryPaneProps } from "./SummaryPane";
import type { FolderPaneProps } from "./FolderPane";
import type { GitPaneProps } from "./GitPane";

const SUMMARY: SummaryPaneProps = {
  workspaceLabel: "daimon",
  branch: null,
  remoteHost: "",
  onOpenRemote: () => {},
  hasRun: false,
  context: null,
  connected: 0,
  onOpenConnections: () => {},
  artifacts: [],
  diff: { files: 0, additions: 0, deletions: 0 },
  diffState: { error: null, archived: false },
  runFinished: false,
  onOpenDiff: () => {},
  runs: { running: [], finished: 0 },
  now: 0,
};

const FOLDER: FolderPaneProps = {
  filesApi: { files: [], refresh: async () => {}, readFile: async () => "", writeFile: async () => {} } as unknown as WorkspaceFilesApi,
  openFilePath: null,
  onOpenFile: () => {},
  workspace: "",
  workspaces: [{ id: "", label: "daimon", hint: "repo completo" }],
  onSelectWorkspace: () => {},
  onOpenLocalFolder: () => {},
  onCloneRepo: () => {},
};

const VAULT = { vault: { workspace: "tienda", names: [], error: null, save: async () => {}, remove: async () => {} }, asked: [], onAnswered: () => {} };
const GIT: GitPaneProps = { repo: "tienda", appendOutput: () => {}, model: "m", onTreeChanged: () => {}, onOpenFile: () => {} };

// Las tres vistas reales dependen de sockets, iframes y del filesystem del
// host — acá sólo importa que PaneStackView las monta/desmonta correctamente
// y les pasa lo que corresponde, no su contenido interno.
const browserProps = vi.hoisted(() => ({ onEmptyChange: undefined as ((empty: boolean) => void) | undefined }));
vi.mock("./BrowserPane", () => ({
  BrowserPane: ({ onEmptyChange }: { onEmptyChange?: (empty: boolean) => void }) => {
    browserProps.onEmptyChange = onEmptyChange;
    return <div data-testid="pane-browser" />;
  },
}));
vi.mock("./TerminalView", () => ({
  TerminalView: ({ onAttachSelection }: { onAttachSelection?: (text: string) => void }) => (
    <button data-testid="pane-terminal" onClick={() => onAttachSelection?.("error")} />
  ),
}));
vi.mock("./FilesPane", () => ({
  FilesPane: () => <div data-testid="pane-files" />,
}));
const capturedDiffProps = vi.hoisted(() => ({
  onReviewed: undefined as ((checksum: string) => void) | undefined,
}));

vi.mock("./DiffPane", () => ({
  DiffPane: ({
    runId,
    live,
    onReviewed,
  }: {
    runId: string | null;
    live: boolean;
    onReviewed?: (checksum: string) => void;
  }) => {
    capturedDiffProps.onReviewed = onReviewed;
    return <div data-testid="pane-diff" data-run-id={String(runId)} data-live={String(live)} />;
  },
}));

afterEach(() => {
  cleanup();
  capturedDiffProps.onReviewed = undefined;
});

function stubTerminal(overrides: Partial<PtyTerminalApi> = {}): PtyTerminalApi {
  return {
    attach: vi.fn(() => () => {}),
    selection: vi.fn(() => ""),
    clearSelection: vi.fn(),
    onSelection: vi.fn(() => () => {}),
    notify: vi.fn(),
    type: vi.fn(),
    clear: vi.fn(),
    syncTheme: vi.fn(),
    tabs: [{ id: 1, label: "daimon", folder: "" }],
    activeId: 1,
    addTab: vi.fn(),
    selectTab: vi.fn(),
    showPort: vi.fn(() => false),
    closeTab: vi.fn(),
    ...overrides,
  };
}

function stubFilesApi(): WorkspaceFilesApi {
  return {
    files: [],
    loaded: true,
    loadError: null,
    refresh: vi.fn(async () => {}),
    readFile: vi.fn(async () => ""),
    writeFile: vi.fn(async () => {}),
  };
}

describe("PaneStackView", () => {
  it("con la pila vacía muestra el texto de invitación en vez de una pantalla en blanco", () => {
    render(
      <PaneStackView
        openPanes={[]}
        onClosePane={() => {}}
        terminal={stubTerminal()}
        scopedFilesApi={stubFilesApi()}
        theme="dark"
        onFileSaved={() => {}}
        openFilePath={null}
        summary={SUMMARY}
        folder={FOLDER}
        git={GIT}
        vault={VAULT}
      />,
    );

    expect(
      screen.getByText("Elegí un panel en la barra del chat."),
    ).toBeTruthy();
    expect(screen.queryByTestId("pane-browser")).toBeNull();
    expect(screen.queryByTestId("pane-terminal")).toBeNull();
    expect(screen.queryByTestId("pane-files")).toBeNull();
  });

  it("dibuja una ventana por pane abierto, cada una con su encabezado (ícono + nombre)", () => {
    render(
      <PaneStackView
        openPanes={["files", "terminal"]}
        onClosePane={() => {}}
        terminal={stubTerminal()}
        scopedFilesApi={stubFilesApi()}
        theme="dark"
        onFileSaved={() => {}}
        openFilePath={null}
        summary={SUMMARY}
        folder={FOLDER}
        git={GIT}
        vault={VAULT}
      />,
    );

    expect(screen.getByTestId("pane-files")).toBeTruthy();
    expect(screen.getByTestId("pane-terminal")).toBeTruthy();
    expect(screen.getByText("Editor")).toBeTruthy();
    expect(screen.getByText("Terminal")).toBeTruthy();
  });

  it("una ventana sola ocupa todo el alto aunque haya guardado un peso chico", () => {
    // Achicar el Resumen contra otra ventana y después cerrar la otra lo dejaba con
    // peso 0,088: solo, se quedaba con el 9 % del alto y el resto quedaba vacío.
    localStorage.setItem(
      "daimon.editor.pane-weights",
      JSON.stringify({ summary: 0.088, terminal: 0.15, diff: 1.9 }),
    );
    const props = {
      onClosePane: () => {},
      scopedFilesApi: stubFilesApi(),
      theme: "dark" as const,
      onFileSaved: () => {},
      openFilePath: null,
      summary: SUMMARY,
      folder: FOLDER,
      git: GIT,
      vault: VAULT,
    };
    const { unmount } = render(<PaneStackView openPanes={["summary"]} terminal={stubTerminal()} {...props} />);
    const grow = (name: string) => Number(screen.getByRole("region", { name }).style.flexGrow);
    expect(grow("Resumen")).toBe(1);
    unmount();
    // Con dos, se conserva la proporción guardada y entre las dos llenan la columna.
    render(<PaneStackView openPanes={["summary", "terminal"]} terminal={stubTerminal()} {...props} />);
    expect(grow("Resumen") + grow("Terminal")).toBeCloseTo(1);
    expect(grow("Resumen") / grow("Terminal")).toBeCloseTo(0.088 / 0.15);
    localStorage.removeItem("daimon.editor.pane-weights");
  });

  it("con un solo panel no hay encabezado: el ícono resaltado arriba ya dice cuál es", () => {
    const props = {
      onClosePane: () => {},
      scopedFilesApi: stubFilesApi(),
      theme: "dark" as const,
      onFileSaved: () => {},
      openFilePath: null,
      summary: SUMMARY,
      folder: FOLDER,
      git: GIT,
      vault: VAULT,
    };
    const { rerender } = render(<PaneStackView openPanes={["summary"]} terminal={stubTerminal()} {...props} />);
    expect(screen.queryByLabelText("Cerrar Resumen")).toBeNull();
    expect(screen.getByRole("region", { name: "Resumen" })).toBeTruthy();
    // El Editor no tiene ícono arriba: solo, igual muestra su encabezado y su ✕.
    rerender(<PaneStackView openPanes={["files"]} terminal={stubTerminal()} {...props} />);
    expect(screen.getByLabelText("Cerrar Editor")).toBeTruthy();
    rerender(<PaneStackView openPanes={["terminal"]} terminal={stubTerminal()} {...props} />);
    expect(screen.queryByLabelText("Cerrar Terminal")).toBeNull();
  });

  it("cerrar una ventana llama a onClosePane con ese pane, no con otro", () => {
    const onClosePane = vi.fn();
    render(
      <PaneStackView
        openPanes={["files", "terminal", "browser"]}
        onClosePane={onClosePane}
        terminal={stubTerminal()}
        scopedFilesApi={stubFilesApi()}
        theme="dark"
        onFileSaved={() => {}}
        openFilePath={null}
        summary={SUMMARY}
        folder={FOLDER}
        git={GIT}
        vault={VAULT}
      />,
    );

    fireEvent.click(screen.getByLabelText("Cerrar Terminal"));

    expect(onClosePane).toHaveBeenCalledTimes(1);
    expect(onClosePane).toHaveBeenCalledWith("terminal");
  });

  it("ninguna ventana tiene «Limpiar», tampoco la terminal con marco", () => {
    render(
      <PaneStackView
        openPanes={["files", "terminal"]}
        onClosePane={() => {}}
        terminal={stubTerminal()}
        scopedFilesApi={stubFilesApi()}
        theme="dark"
        onFileSaved={() => {}}
        openFilePath={null}
        summary={SUMMARY}
        folder={FOLDER}
        git={GIT}
        vault={VAULT}
      />,
    );

    expect(screen.queryByText("Limpiar")).toBeNull();
  });

  it("la ventana de Cambios recibe la ejecución activa y si sigue trabajando", () => {
    const onDiffReviewed = vi.fn();
    render(
      <PaneStackView
        openPanes={["diff"]}
        onClosePane={() => {}}
        terminal={stubTerminal()}
        scopedFilesApi={stubFilesApi()}
        theme="dark"
        onFileSaved={() => {}}
        openFilePath={null}
        summary={SUMMARY}
        folder={FOLDER}
        git={GIT}
        vault={VAULT}
        runId="run-42"
        runLive
        onDiffReviewed={onDiffReviewed}
      />,
    );

    const pane = screen.getByTestId("pane-diff");
    expect(pane.dataset.runId).toBe("run-42");
    expect(pane.dataset.live).toBe("true");
    expect(screen.getByRole("region", { name: "Cambios" })).toBeTruthy();
    // Guarda la propia identidad del callback: si PaneStackView dejara de
    // reenviar `onDiffReviewed` a DiffPane (o pasara otra función), el
    // checksum que se ve en pantalla dejaría de contar como revisión para
    // el gate de /finish sin que ningún otro test lo note.
    expect(capturedDiffProps.onReviewed).toBe(onDiffReviewed);
  });
});

describe("PaneStackView · el Resumen", () => {
  it("el Resumen es la primera pestaña", () => {
    expect(PANE_ORDER[0]).toBe("summary");
    expect(PANE_META.summary.label).toBe("Resumen");
  });
});

describe("PaneStackView · Carpeta y Git", () => {
  it("Carpeta y Git son paneles", () => {
    expect(PANE_META.folder.label).toBe("Carpeta");
    expect(PANE_META.git.label).toBe("Git");
  });

  it("el panel Carpeta muestra la carpeta de trabajo", () => {
    render(
      <PaneStackView
        openPanes={["folder"]}
        onClosePane={() => {}}
        terminal={stubTerminal()}
        scopedFilesApi={FOLDER.filesApi}
        theme="dark"
        onFileSaved={() => {}}
        openFilePath={null}
        summary={SUMMARY}
        folder={FOLDER}
        git={GIT}
        vault={VAULT}
      />,
    );
    expect(screen.getByText("Carpeta de trabajo")).toBeTruthy();
  });
});

describe("PaneStackView · el alto (5/11)", () => {
  const props = () => ({
    onClosePane: () => {},
    terminal: stubTerminal(),
    scopedFilesApi: stubFilesApi(),
    theme: "dark" as const,
    onFileSaved: () => {},
    openFilePath: null,
    summary: SUMMARY,
    folder: FOLDER,
    git: GIT,
    vault: VAULT,
  });
  const region = (name: string) => screen.getByRole("region", { name });
  const EMPTY_DIFF = { files: [], status: "", checksum: "", loading: false, error: null, archived: false };

  it("Cambios sin diff mide su aviso, no reparte alto, y no tiene manija al lado", () => {
    render(<PaneStackView openPanes={["terminal", "diff"]} diff={EMPTY_DIFF} {...props()} />);
    expect(region("Cambios").style.flex).toBe("0 0 auto");
    expect(screen.queryAllByRole("separator")).toHaveLength(0);
    // La otra llena la columna: no queda un hueco donde estaría Cambios.
    expect(Number(region("Terminal").style.flexGrow)).toBeCloseTo(1);
  });

  it("con diff, Cambios vuelve a repartir el alto y la manija aparece", () => {
    const diff = { ...EMPTY_DIFF, files: [{ path: "a.ts" }] } as never;
    render(<PaneStackView openPanes={["terminal", "diff"]} diff={diff} {...props()} />);
    expect(Number(region("Cambios").style.flexGrow)).toBeGreaterThan(0);
    expect(screen.getAllByRole("separator")).toHaveLength(1);
  });

  it("el Navegador sin página es compacto y se agranda al abrir una", () => {
    render(<PaneStackView openPanes={["terminal", "browser"]} {...props()} />);
    act(() => browserProps.onEmptyChange?.(true));
    expect(region("Navegador").style.flex).toBe("0 0 auto");
    act(() => browserProps.onEmptyChange?.(false));
    expect(Number(region("Navegador").style.flexGrow)).toBeGreaterThan(0);
  });

  it("una ventana con encabezado nunca baja del mínimo, aunque su peso guardado sea chiquito", () => {
    localStorage.setItem("daimon.editor.pane-weights", JSON.stringify({ terminal: 0.001, summary: 5 }));
    render(<PaneStackView openPanes={["summary", "terminal"]} {...props()} />);
    expect(region("Terminal").style.minHeight).toBe("72px");
    localStorage.removeItem("daimon.editor.pane-weights");
  });
});

describe("PaneStackView · con pestañas", () => {
  it("se ve sólo el panel al frente; los otros quedan montados pero ocultos", () => {
    const terminal = stubTerminal();
    const props = {
      onClosePane: () => {},
      scopedFilesApi: stubFilesApi(),
      theme: "dark" as const,
      onFileSaved: () => {},
      openFilePath: null,
      summary: SUMMARY,
      folder: FOLDER,
      git: GIT,
      vault: VAULT,
    };
    const { rerender } = render(
      <PaneStackView openPanes={["summary", "terminal"]} activePane="terminal" terminal={terminal} {...props} />,
    );
    const panel = (label: string) => document.querySelector(`[role="tabpanel"][aria-label="${label}"]`) as HTMLElement;
    const resumen = panel("Resumen");
    const term = panel("Terminal");
    expect(resumen.hidden).toBe(true);
    expect(term.hidden).toBe(false);
    // Sin manijas entre ventanas: hay una sola a la vista.
    expect(screen.queryByRole("separator")).toBeNull();
    rerender(<PaneStackView openPanes={["summary", "terminal"]} activePane="summary" terminal={terminal} {...props} />);
    // El mismo nodo: cambiar de pestaña no desmonta la terminal.
    expect(panel("Terminal")).toBe(term);
    expect(term.hidden).toBe(true);
  });

  it.each([["terminal" as const], [undefined]])("lo marcado en la Terminal sale para el chat, con pestañas y apilada (%s)", (activePane) => {
    const onAttachTerminal = vi.fn();
    render(
      <PaneStackView
        openPanes={["terminal"]}
        activePane={activePane}
        terminal={stubTerminal()}
        onAttachTerminal={onAttachTerminal}
        onClosePane={vi.fn()}
        scopedFilesApi={stubFilesApi()}
        openFilePath={null}
        theme="dark"
        onFileSaved={vi.fn()}
        summary={SUMMARY}
        folder={FOLDER}
        git={GIT}
        vault={VAULT}
      />,
    );
    fireEvent.click(screen.getByTestId("pane-terminal"));
    expect(onAttachTerminal.mock.calls).toEqual([["error"]]);
  });

  it("al pasar a otro proyecto no queda escrita la clave del anterior: se guardaría en el que no es", () => {
    const props = (workspace: string) => ({
      onClosePane: () => {}, terminal: stubTerminal(), scopedFilesApi: stubFilesApi(), theme: "dark" as const, onFileSaved: () => {},
      openFilePath: null, summary: SUMMARY, folder: FOLDER, git: GIT, openPanes: ["vault" as const],
      vault: { ...VAULT, vault: { ...VAULT.vault, workspace } },
    });
    const { rerender } = render(<PaneStackView {...props("tienda")} />);
    const value = () => screen.getByLabelText("Valor de la clave") as HTMLInputElement;
    fireEvent.change(value(), { target: { value: "de la tienda" } });
    rerender(<PaneStackView {...props("blog")} />);
    expect(value().value).toBe("");
  });
});
