// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render as renderRaw, screen, waitFor } from "@testing-library/react";

import type { AgentModelChoice } from "../app/agentModels";
import { TEAM_STORAGE_KEY } from "../app/teamChoice";
import type { ChatModelOption } from "../app/models";
import type { ModelTagAssignments } from "../app/modelTagsApi";
import type { PickedElement } from "../app/pickedElements";
import type { BrowserPicking } from "./editor/BrowserPane";
import { EditorPanel } from "./EditorPanel";

/**
 * Del selector del editor al body de `POST /coding-runs`: elegir el Equipo
 * hace que la corrida pida `team`, elegir un modelo concreto vuelve a
 * `model_ref`, y la elección sobrevive a volver a abrir el editor.
 */

const render = renderRaw;

const PICKED: PickedElement = {
  id: "a", tag: "button", label: "Guardar", text: "Guardar", selector: "#menu > button", components: ["BotBar"],
  html: "", styles: {}, width: 1, height: 1, url: "http://localhost:5173/",
};

const TAGS: ModelTagAssignments = {
  arquitecto: {
    target: "pc_ds",
    model: "deepseek-v4-pro",
    model_ref: "connection:pc_ds/deepseek-v4-pro",
  },
  peon: { target: "local", model: null, model_ref: "local" },
};

vi.mock("../hooks/useModelTags", () => ({
  useModelTags: () => ({ tags: TAGS, error: null, refresh: () => {} }),
}));

vi.mock("../hooks/useProviderConnections", () => ({
  useProviderConnections: () => [],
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
  PaneStackView: ({ picking }: { picking: BrowserPicking }) => (
    <button type="button" onClick={() => picking.onChange([PICKED, { ...PICKED, id: "b", label: "Cancelar" }])}>
      marcar dos
    </button>
  ),
}));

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

// El Resumen lee el diff y la rama por su cuenta: sin red en el test.
vi.mock("../hooks/useRunDiff", () => ({
  useRunDiff: () => ({ files: [], status: "", checksum: "", loading: false, error: null }),
}));
vi.mock("../hooks/useCurrentBranch", () => ({ useCurrentBranch: () => null }));
vi.mock("./markup/MarkupEditor", () => ({
  MarkupEditor: (props: { onSave: (image: { base64: string; mime: string }) => void }) => (
    <button type="button" onClick={() => props.onSave({ base64: "TUFSQ0FEQQ", mime: "image/jpeg" })}>
      guardar marcas
    </button>
  ),
}));

vi.mock("../hooks/useMediaQuery", () => ({
  useMediaQuery: () => false,
}));

const MODELS: ChatModelOption[] = [
  {
    id: "qwen3-vl-30b",
    label: "Qwen3-VL 30B",
    provider: "local",
    brand: "qwen",
    locked: false,
    description: "local",
  },
];

beforeAll(() => {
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
  localStorage.clear();
});

function renderPanel() {
  const onStartTeam = vi.fn(
    async (_text: string, _workspace: string, _ids: string[] | undefined, _choice: AgentModelChoice) => {},
  );
  render(
    <EditorPanel
      models={MODELS}
      modelId="qwen3-vl-30b"
      onSelectModel={() => {}}
      modelMode="local"
      onModeChange={() => {}}
      onStartTeam={onStartTeam}
    />,
  );
  return onStartTeam;
}

async function submit(onStartTeam: ReturnType<typeof renderPanel>): Promise<AgentModelChoice> {
  const input = screen.getByPlaceholderText("Planeá, construí — / para módulos, @ para contexto");
  fireEvent.change(input, { target: { value: "Arreglá el parser" } });
  fireEvent.submit(input.closest("form")!);
  await waitFor(() => expect(onStartTeam).toHaveBeenCalledTimes(1));
  return onStartTeam.mock.calls[0]![3];
}

describe("EditorPanel · el Equipo en el selector de modelo", () => {
  it("con el Equipo elegido, la corrida pide team y la elección queda guardada", async () => {
    const onStartTeam = renderPanel();
    fireEvent.click(screen.getByTitle("Qwen3-VL 30B"));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Equipo/ }));

    const choice = await submit(onStartTeam);

    expect(choice).toEqual({ writerAgent: "native-coder", team: true });
    expect(localStorage.getItem(TEAM_STORAGE_KEY)).toBe("true");
  });

  it("el Equipo guardado vale al volver a abrir el editor", async () => {
    localStorage.setItem(TEAM_STORAGE_KEY, "true");
    const onStartTeam = renderPanel();
    expect(screen.getByTitle("Equipo · deepseek-v4-pro → local")).toBeTruthy();

    const choice = await submit(onStartTeam);

    expect(choice).toEqual({ writerAgent: "native-coder", team: true });
  });

  it("elegir un modelo concreto suelta el Equipo y vuelve a model_ref", async () => {
    localStorage.setItem(TEAM_STORAGE_KEY, "true");
    const onStartTeam = renderPanel();
    fireEvent.click(screen.getByTitle("Equipo · deepseek-v4-pro → local"));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Qwen3-VL 30B/ }));

    const choice = await submit(onStartTeam);

    expect(choice).toEqual({ writerAgent: "native-coder", modelRef: "local" });
    expect(localStorage.getItem(TEAM_STORAGE_KEY)).toBe("false");
  });
});

/**
 * Cada pedido arranca una sesión nueva en la carpeta del editor. Esa carpeta
 * tiene que ser la de la sesión abierta: antes el editor arrancaba con la
 * última carpeta guardada y elegir una sesión de otra carpeta no la movía, así
 * que el pedido de seguimiento corría en otro lado.
 */
describe("EditorPanel · la carpeta del pedido es la de la sesión", () => {
  const WORKSPACE_KEY = "daimon.workspace.scope";
  const sessionIn = (id: string, workspace: string) => ({
    id,
    title: id,
    workspace,
    surface: "editor",
    createdAt: 0,
    updatedAt: 0,
  });

  function renderWith(props: Partial<React.ComponentProps<typeof EditorPanel>>) {
    const onStartTeam = vi.fn(async () => {});
    const element = (extra: Partial<React.ComponentProps<typeof EditorPanel>>) => (
      <EditorPanel
        models={MODELS}
        modelId="qwen3-vl-30b"
        onSelectModel={() => {}}
        modelMode="local"
        onModeChange={() => {}}
        onStartTeam={onStartTeam}
        {...props}
        {...extra}
      />
    );
    const view = render(element({}));
    return { onStartTeam, rerender: (extra: Partial<React.ComponentProps<typeof EditorPanel>>) => view.rerender(element(extra)) };
  }

  async function submitAndGetWorkspace(onStartTeam: ReturnType<typeof vi.fn>, call = 1) {
    const input = screen.getByPlaceholderText("Planeá, construí — / para módulos, @ para contexto");
    fireEvent.change(input, { target: { value: "Seguí con esto" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(onStartTeam).toHaveBeenCalledTimes(call));
    return onStartTeam.mock.calls[call - 1]![1];
  }

  it("con una sesión abierta, el pedido sale en su carpeta y no en la guardada", async () => {
    localStorage.setItem(WORKSPACE_KEY, "services");
    const { onStartTeam } = renderWith({ activeSession: sessionIn("a", "apps"), activeSessionId: "a" });
    expect(await submitAndGetWorkspace(onStartTeam)).toBe("apps");
  });

  it("al pasar a una sesión de otra carpeta, el pedido la sigue", async () => {
    const { onStartTeam, rerender } = renderWith({ activeSession: sessionIn("a", "apps"), activeSessionId: "a" });
    rerender({ activeSession: sessionIn("b", "services"), activeSessionId: "b" });
    expect(await submitAndGetWorkspace(onStartTeam)).toBe("services");
  });

  it("sin sesión y de vuelta a la misma, la vuelve a seguir", async () => {
    const { onStartTeam, rerender } = renderWith({ activeSession: sessionIn("a", "apps"), activeSessionId: "a" });
    rerender({ activeSession: null, activeSessionId: null });
    rerender({ activeSession: sessionIn("a", "docs"), activeSessionId: "a" });
    expect(await submitAndGetWorkspace(onStartTeam)).toBe("docs");
  });

  it("una sesión sin carpeta (null del host) deja la carpeta como está", async () => {
    localStorage.setItem(WORKSPACE_KEY, "apps");
    const { onStartTeam, rerender } = renderWith({});
    rerender({ activeSession: { ...sessionIn("x", ""), workspace: null as unknown as string }, activeSessionId: "x" });
    expect(await submitAndGetWorkspace(onStartTeam)).toBe("apps");
  });

  it("la ventana de una sesión no pisa la carpeta que recuerda la principal", () => {
    localStorage.setItem(WORKSPACE_KEY, "apps");
    renderWith({ activeSession: sessionIn("b", "services"), activeSessionId: "b", rememberWorkspace: false });
    expect(localStorage.getItem(WORKSPACE_KEY)).toBe("apps");
  });

  it("la principal recuerda la carpeta de la sesión que eligió", () => {
    renderWith({ activeSession: sessionIn("b", "services"), activeSessionId: "b" });
    expect(localStorage.getItem(WORKSPACE_KEY)).toBe("services");
  });
});

describe("EditorPanel · fotos en el input de Código", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubUpload() {
    const uploads: File[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).endsWith("/v1/agent-context/attachments")) {
          const file = (init?.body as FormData).get("file") as File;
          uploads.push(file);
          return new Response(
            JSON.stringify({ id: `att-${uploads.length}`, name: file.name, content_type: file.type, kind: "image", size: file.size, checksum: "x" }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("{}", { status: 404 });
      }),
    );
    return uploads;
  }

  it("una imagen pegada espera como miniatura y se sube recién al mandar", async () => {
    const uploads = stubUpload();
    const onStartTeam = renderPanel();
    const input = screen.getByPlaceholderText("Planeá, construí — / para módulos, @ para contexto");
    const image = new File([new Uint8Array([65, 66, 67])], "captura.png", { type: "image/png" });
    fireEvent.paste(input, { clipboardData: { files: [image], getData: () => "" } });
    await screen.findByAltText("Foto adjunta");
    expect(uploads).toHaveLength(0);

    await submit(onStartTeam);
    expect(onStartTeam.mock.calls[0]![2]).toEqual(["att-1"]);
    expect(uploads[0]!.name).toBe("captura.png");
    await waitFor(() => expect(screen.queryByAltText("Foto adjunta")).toBeNull());
  });

  it("una imagen elegida con el + también espera; un archivo de texto se sube como antes", async () => {
    const uploads = stubUpload();
    renderPanel();
    const picker = document.querySelector('input[type="file"]') as HTMLInputElement;
    const image = new File([new Uint8Array([65])], "foto.png", { type: "image/png" });
    const text = new File(["hola"], "notas.md", { type: "text/markdown" });
    fireEvent.change(picker, { target: { files: [image, text] } });
    await screen.findByAltText("Foto adjunta");
    await waitFor(() => expect(uploads.map((f) => f.name)).toEqual(["notas.md"]));
  });

  it("los elementos marcados en el Navegador esperan como fichas y viajan con el pedido", async () => {
    const uploads = stubUpload();
    const onStartTeam = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Navegador" }));
    fireEvent.click(await screen.findByRole("button", { name: "marcar dos" }));
    expect(screen.getByRole("list", { name: "Elementos marcados" }).textContent).toBe("1Guardar2Cancelar");
    fireEvent.click(screen.getByRole("button", { name: "Quitar 1: Guardar" }));
    expect(uploads).toHaveLength(0);

    await submit(onStartTeam);
    expect(onStartTeam.mock.calls[0]![2]).toEqual(["att-1"]);
    const sent = await uploads[0]!.text();
    expect(sent).toContain('1. <button> "Cancelar"');
    expect(sent).not.toContain('2. <');
    await waitFor(() => expect(screen.queryByRole("list", { name: "Elementos marcados" })).toBeNull());
  });

  it("lo marcado es lo que se sube", async () => {
    const uploads = stubUpload();
    const onStartTeam = renderPanel();
    const input = screen.getByPlaceholderText("Planeá, construí — / para módulos, @ para contexto");
    fireEvent.paste(input, {
      clipboardData: { files: [new File([new Uint8Array([65])], "captura.png", { type: "image/png" })], getData: () => "" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Marcar la foto" }));
    fireEvent.click(screen.getByRole("button", { name: "guardar marcas" }));
    expect((screen.getByAltText("Foto adjunta") as HTMLImageElement).src).toBe("data:image/jpeg;base64,TUFSQ0FEQQ");
    await submit(onStartTeam);
    expect([uploads[0]!.name, uploads[0]!.type]).toEqual(["captura.jpg", "image/jpeg"]);
  });

  it("pegar respeta el tope de 10 adjuntos, como elegir con el +", async () => {
    stubUpload();
    renderPanel();
    const input = screen.getByPlaceholderText("Planeá, construí — / para módulos, @ para contexto");
    for (let i = 0; i < 11; i++) {
      fireEvent.paste(input, {
        clipboardData: { files: [new File([new Uint8Array([65])], `c${i}.png`, { type: "image/png" })], getData: () => "" },
      });
      await waitFor(() => expect(screen.getAllByAltText("Foto adjunta").length).toBe(Math.min(i + 1, 10)));
    }
    expect(screen.getAllByAltText("Foto adjunta")).toHaveLength(10);
  });
});
