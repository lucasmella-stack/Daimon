// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ChatPanel, type WorkMode } from "./ChatPanel";

/**
 * Work-mode submit (~183-197 in ChatPanel.tsx) never had a test: neither the
 * "no folder chosen" guard, the happy path that calls `onStartWork`, nor
 * what happens when `onStartWork` rejects (draft must come back so the
 * person doesn't lose what they typed). ChatComposer is mocked to a plain
 * form so we drive `handleSubmit` directly, the same way ChatComposer.test.tsx
 * and AgentPrompt.test.tsx mock out their own heavy siblings.
 */

vi.mock("./ChatComposer", () => ({
  ChatComposer: (props: {
    draft: string;
    setDraft: (value: string) => void;
    onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
    hasMessages: boolean;
    workIntent?: string;
    onToggleWorkIntent?: () => void;
    isThinking: boolean;
    onStop?: () => void;
    stopLabel?: string;
    runBadge?: React.ReactNode;
  }) => (
    <form onSubmit={props.onSubmit} data-has-messages={String(props.hasMessages)}>
      {props.runBadge}
      <input aria-label="draft" value={props.draft} onChange={(e) => props.setDraft(e.target.value)} />
      {props.workIntent && (
        <button type="button" onClick={props.onToggleWorkIntent}>
          intención: {props.workIntent}
        </button>
      )}
      {props.isThinking && props.onStop ? (
        <button type="button" aria-label={props.stopLabel ?? "Detener respuesta"} onClick={props.onStop} />
      ) : (
        <button type="submit">Enviar</button>
      )}
    </form>
  ),
}));

// jsdom no trae `matchMedia`; algunos hijos reales del árbol (aunque no se
// rendericen en estos tests) lo consultan al montarse.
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

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

function buildWork(overrides: Partial<WorkMode> = {}): WorkMode {
  return {
    mode: "work",
    onModeChange: vi.fn(),
    folder: null,
    onPickFolder: vi.fn(),
    onStartWork: vi.fn(async () => undefined),
    activeRun: null,
    phaseLabel: "Sin ejecución",
    pendingApprovals: [],
    artifacts: [],
    runTasks: [],
    intentOverride: null,
    onIntentOverride: vi.fn(),
    onRunCommand: vi.fn(async () => ""),
    ...overrides,
  };
}

const BASE_PROPS = {
  history: [],
  streamingReply: "",
  model: "",
  models: [],
  onSelectModel: vi.fn(),
  modelMode: "local" as const,
  onModeChange: vi.fn(),
  endpoint: "localhost:8082",
  voiceMode: false,
  isThinking: false,
  isSpeaking: false,
  phase: "idle" as const,
  phaseLabel: "",
  turnStartedAt: null,
  bubbleState: "idle" as const,
  bubbleAmplitude: 0,
  transcript: "",
  chatError: null,
  voiceError: null,
  onSend: vi.fn(async () => ""),
  onClear: vi.fn(),
  onToggleVoice: vi.fn(),
  onCancelSpeech: vi.fn(),
  onDictate: vi.fn(),
  isDictating: false,
};

function typeAndSubmit(text: string) {
  const input = screen.getByLabelText("draft");
  fireEvent.change(input, { target: { value: text } });
  fireEvent.submit(input.closest("form")!);
}

describe("ChatPanel: envío en modo Work", () => {
  it("sin carpeta elegida, restaura el borrador y muestra el error sin llamar a onStartWork", async () => {
    const onStartWork = vi.fn(async () => undefined);
    const work = buildWork({ folder: null, onStartWork });
    render(<ChatPanel {...BASE_PROPS} work={work} />);

    typeAndSubmit("arreglá el bug del login");

    expect(await screen.findByText("Elegí primero una carpeta para trabajar.")).toBeTruthy();
    expect(onStartWork).not.toHaveBeenCalled();
    expect((screen.getByLabelText("draft") as HTMLInputElement).value).toBe("arreglá el bug del login");
  });

  it("con carpeta elegida, llama a onStartWork con el texto y la carpeta, y limpia el borrador", async () => {
    const onStartWork = vi.fn(async () => undefined);
    const work = buildWork({ folder: "/home/ana/proyectos/mi-app", onStartWork });
    render(<ChatPanel {...BASE_PROPS} work={work} />);

    typeAndSubmit("arreglá el bug del login");

    await vi.waitFor(() => expect(onStartWork).toHaveBeenCalledWith("arreglá el bug del login", "/home/ana/proyectos/mi-app", "change"));
    await vi.waitFor(() => expect((screen.getByLabelText("draft") as HTMLInputElement).value).toBe(""));
    expect(screen.queryByText("Elegí primero una carpeta para trabajar.")).toBeNull();
  });

  it("si onStartWork rechaza, restaura el borrador y muestra el mensaje de error", async () => {
    const onStartWork = vi.fn(async () => {
      throw new Error("El host de agentes no respondió.");
    });
    const work = buildWork({ folder: "/home/ana/proyectos/mi-app", onStartWork });
    render(<ChatPanel {...BASE_PROPS} work={work} />);

    typeAndSubmit("arreglá el bug del login");

    expect(await screen.findByText("El host de agentes no respondió.")).toBeTruthy();
    expect((screen.getByLabelText("draft") as HTMLInputElement).value).toBe("arreglá el bug del login");
  });
});

/**
 * Sesión vacía: el input tiene que quedar alto, no pegado abajo. Antes la
 * región de mensajes ocupaba `flex-1` aunque no hubiera nada, y el `my-auto`
 * del composer no tenía espacio libre para centrarse.
 */
describe("ChatPanel: sesión vacía", () => {
  it("sin mensajes monta el escenario centrado y no la región de mensajes", () => {
    render(<ChatPanel {...BASE_PROPS} />);
    expect(screen.getByTestId("chat-empty-stage")).toBeTruthy();
    expect(screen.getByLabelText("draft").closest("form")?.getAttribute("data-has-messages")).toBe("false");
  });

  it("con historial deja el escenario y el input baja al pie", () => {
    render(<ChatPanel {...BASE_PROPS} history={[{ role: "user", content: "hola" }]} />);
    expect(screen.queryByTestId("chat-empty-stage")).toBeNull();
    expect(screen.getByLabelText("draft").closest("form")?.getAttribute("data-has-messages")).toBe("true");
  });

  // 16/12: con el primer mensaje el cuadro se desmontaba (cambiaba de padre) y perdía el foco: había
  // que hacer clic para escribir el segundo.
  it("el primer mensaje no desmonta el cuadro de texto: sigue siendo el mismo y con el foco", () => {
    const { rerender } = render(<ChatPanel {...BASE_PROPS} />);
    const before = screen.getByLabelText("draft");
    before.focus();

    rerender(<ChatPanel {...BASE_PROPS} history={[{ role: "user", content: "hola" }]} />);

    expect(screen.getByLabelText("draft")).toBe(before);
    expect(document.activeElement).toBe(before);
  });

  it("una ejecución de Work cuenta como contenido: la tarjeta va arriba del input, no centrada", () => {
    const run = { id: "run_1", objective: "arreglá el login", status: "running", tasks: [] } as unknown as NonNullable<WorkMode["activeRun"]>;
    render(<ChatPanel {...BASE_PROPS} work={buildWork({ folder: "/home/ana/x", activeRun: run })} />);
    expect(screen.queryByTestId("chat-empty-stage")).toBeNull();
  });

  // 8/12 (Lucas, foto 2): el trabajo del equipo creció y empujó el cuadro de texto fuera de la vista;
  // la página entera se corrió para abajo. Va dentro de la zona que ya tiene scroll, bajo la charla.
  it("lo de Work va dentro de la zona con scroll: el cuadro de texto queda siempre a la vista", () => {
    const run = { id: "run_1", objective: "arreglá el login", status: "running", tasks: [] } as unknown as NonNullable<WorkMode["activeRun"]>;
    render(<ChatPanel {...BASE_PROPS} work={buildWork({ folder: "/home/ana/x", activeRun: run })} />);

    const pedido = screen.getByText("arreglá el login");
    const scroller = pedido.closest(".overflow-y-auto");
    expect(scroller).not.toBeNull();
    expect(scroller?.contains(screen.getByLabelText("draft"))).toBe(false);
    // Y con el globo de los mensajes del chat: el del Editor no tiene color acá.
    expect(pedido.className).toContain("deck-block");
  });

  // 8/12: el texto ocupaba lugar sin decir nada. El permiso dura hasta cerrar la app.
  it("con la carpeta ya permitida no se repite el cartel de que cambia archivos sin preguntar", () => {
    const run = { id: "run_1", objective: "arreglá el login", status: "running", tasks: [] } as unknown as NonNullable<WorkMode["activeRun"]>;
    render(<ChatPanel {...BASE_PROPS} work={buildWork({ folder: "/home/ana/x", activeRun: run, allowedFolder: "/home/ana/x" })} />);
    expect(screen.queryByText(/sin preguntar/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Volver a preguntar" })).toBeNull();
  });

  // 9/12: si el pedido nombra otra carpeta, va a esa y lo avisa, en una línea y nada más.
  it("avisa en una línea cuando el pedido fue a la carpeta que nombró", () => {
    const run = { id: "run_1", objective: "buscame una imagen en descargas", status: "running", tasks: [] } as unknown as NonNullable<WorkMode["activeRun"]>;
    const notice = "Fui a Descargas, como pediste; la carpeta elegida sigue siendo tienda.";
    render(<ChatPanel {...BASE_PROPS} work={buildWork({ folder: "/home/ana/tienda", activeRun: run, folderNotice: notice })} />);

    const line = screen.getByText(notice);
    expect(line.closest(".overflow-y-auto")).not.toBeNull();
  });

  // 17/11: con el chat vacío, la tarjeta del permiso quedaba arriba de todo y lejos del cuadro.
  it("el permiso que espera también: la tarjeta queda junto al input, con el pedido", () => {
    const permissionRequest = { objective: "agregá un test", folder: "/home/ana/tienda" };
    render(
      <ChatPanel
        {...BASE_PROPS}
        work={buildWork({ folder: "/home/ana/tienda", permissionRequest, onAnswerPermission: vi.fn(async () => undefined) })}
      />,
    );
    expect(screen.queryByTestId("chat-empty-stage")).toBeNull();
    expect(screen.getByText("agregá un test")).toBeTruthy();
  });
});

describe("ChatPanel: en Work, las preguntas van por Consulta y la respuesta se ve", () => {
  it("una pregunta sale como consulta", async () => {
    const onStartWork = vi.fn(async () => undefined);
    render(<ChatPanel {...BASE_PROPS} work={buildWork({ folder: "/home/ana/mi-app", onStartWork })} />);

    typeAndSubmit("¿Dónde se maneja el login? No cambies nada.");

    await vi.waitFor(() => expect(onStartWork).toHaveBeenCalledWith("¿Dónde se maneja el login? No cambies nada.", "/home/ana/mi-app", "ask"));
  });

  it("el chip muestra lo detectado mientras se escribe, y tocarlo lo corrige", () => {
    const onIntentOverride = vi.fn();
    render(<ChatPanel {...BASE_PROPS} work={buildWork({ folder: "/home/ana/mi-app", onIntentOverride })} />);

    fireEvent.change(screen.getByLabelText("draft"), { target: { value: "explicame el login" } });
    fireEvent.click(screen.getByRole("button", { name: "intención: ask" }));

    expect(onIntentOverride).toHaveBeenCalledWith("change");
  });

  // 8/12: en una carpeta personal (Descargas) se busca, nunca se cambia nada.
  it("en una carpeta personal el chip dice consulta aunque el texto pida un cambio", async () => {
    const onStartWork = vi.fn(async () => undefined);
    render(<ChatPanel {...BASE_PROPS} work={buildWork({ folder: "/home/ana/Descargas", folderIsPersonal: true, onStartWork })} />);

    fireEvent.change(screen.getByLabelText("draft"), { target: { value: "borrá las fotos viejas" } });
    expect(screen.getByRole("button", { name: "intención: ask" })).toBeTruthy();
  });

  it("si la persona lo corrigió, sale lo que eligió", async () => {
    const onStartWork = vi.fn(async () => undefined);
    render(<ChatPanel {...BASE_PROPS} work={buildWork({ folder: "/home/ana/mi-app", onStartWork, intentOverride: "change" })} />);

    typeAndSubmit("explicame el login");

    await vi.waitFor(() => expect(onStartWork).toHaveBeenCalledWith("explicame el login", "/home/ana/mi-app", "change"));
  });

  it("lo que contestó el agente se ve en el chat, no sólo el estado de la tarea", () => {
    const run = {
      id: "run_1", sessionId: "ses_1", objective: "¿dónde se maneja el login?", surface: "chat", workspace: "/home/ana/mi-app",
      mode: "auto", status: "completed", createdAt: 0, updatedAt: 0,
      tasks: [{ id: "t1", title: "Responder leyendo el repositorio", agentId: "native-researcher", status: "completed", mandatory: true }],
    };
    const runTasks = [{ id: "t1", title: "Responder leyendo el repositorio", agentId: "native-researcher", status: "completed", output: "En src/auth/login.ts, función iniciarSesion.", error: "", model: "gemma4-e4b" }];
    render(<ChatPanel {...BASE_PROPS} work={buildWork({ folder: "/home/ana/mi-app", activeRun: run as never, runTasks })} />);

    expect(screen.getByText("En src/auth/login.ts, función iniciarSesion.")).toBeTruthy();
  });

  it("una consulta en curso se corta desde el input: el botón de detener cancela la corrida", async () => {
    // 16/11: en Work, mientras el agente leía el repo, el input sólo mostraba los ojos de la voz y
    // no había cómo cortar la corrida sin buscar el Cancelar en la tarjeta.
    const run = {
      id: "run_1", sessionId: "ses_1", objective: "resumime el repo", surface: "chat", workspace: "/home/ana/mi-app",
      mode: "team", status: "running", createdAt: 0, updatedAt: 0,
      tasks: [{ id: "t1", title: "Responder leyendo el repositorio", agentId: "native-researcher", status: "running", mandatory: true }],
    };
    const runTasks = [{ id: "t1", title: "Responder leyendo el repositorio", agentId: "native-researcher", status: "running", output: "", error: "", model: "mellum2.1" }];
    const onRunCommand = vi.fn(async () => "cancelada");
    render(<ChatPanel {...BASE_PROPS} work={buildWork({ folder: "/home/ana/mi-app", activeRun: run as never, runTasks, onRunCommand })} />);

    fireEvent.click(screen.getByRole("button", { name: "Detener" }));

    await vi.waitFor(() => expect(onRunCommand).toHaveBeenCalledWith({ name: "cancel", argument: "" }));
    // En marcha la tarea no se rotula en la conversación: la nombra el cartel de arriba del cuadro (#488).
    expect(screen.queryAllByText("Responder leyendo el repositorio")).toHaveLength(0);
  });

  // 18/11: como la ruedita de Claude: cuánto lleva, una vez, también en el chat. 1/12: el
  // badge va en la fila de abajo del cuadro, como en el Editor; el recuadro se abre arriba.
  it("una tarea de Work en marcha dice debajo del cuadro por qué tarea va; al tocarlo, las tareas se abren arriba", () => {
    const run = {
      id: "run_1", sessionId: "ses_1", objective: "agregá un test", surface: "chat", workspace: "/home/ana/mi-app",
      mode: "team", status: "running", createdAt: 0, updatedAt: 0,
      tasks: [{ id: "t1", title: "Implementar y probar", agentId: "native-coder", status: "running", mandatory: true }],
    };
    const runTasks = [{ id: "t1", title: "Implementar y probar", agentId: "native-coder", status: "running", output: "", error: "", model: "deepseek-flash" }];
    render(<ChatPanel {...BASE_PROPS} work={buildWork({ folder: "/home/ana/mi-app", activeRun: run as never, runTasks })} />);

    // Lo que se anuncia va sin el reloj; el recuadro lo muestra al lado.
    expect(screen.getByRole("status").textContent).toBe("Trabajando · tarea 1 de 1");
    // El badge va adentro del cuadro, en su fila de abajo; el recuadro con el reloj se abre al tocarlo.
    const badge = document.querySelector<HTMLElement>("form [data-run-badge]");
    expect(badge?.querySelector("[data-count]")?.textContent).toBe("1/1");
    expect(document.querySelectorAll("[data-run-badge]")).toHaveLength(1);
    expect(document.querySelector("[data-run-banner]")).toBeNull();
    expect(screen.queryAllByText("Implementar y probar")).toHaveLength(0);

    fireEvent.click(badge!);
    // Abierto, el recuadro queda arriba del cuadro (afuera) y el badge le deja el lugar.
    const box = document.querySelector("[data-run-banner]");
    expect(box?.closest("form")).toBeNull();
    expect(box?.textContent).toContain("Implementar y probar");
    expect(box!.compareDocumentPosition(document.querySelector("form")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.querySelector("[data-run-badge]")).toBeNull();
  });

  it("una consulta no ofrece Diff ni Finalizar: no escribe nada", () => {
    const run = {
      id: "run_1", sessionId: "ses_1", objective: "resumime el repo", surface: "chat", workspace: "/home/ana/mi-app",
      mode: "team", status: "completed", createdAt: 0, updatedAt: 0,
      tasks: [{ id: "t1", title: "Responder leyendo el repositorio", agentId: "native-researcher", status: "completed", mandatory: true }],
    };
    render(<ChatPanel {...BASE_PROPS} work={buildWork({ folder: "/home/ana/mi-app", activeRun: run as never })} />);

    expect(screen.queryByRole("button", { name: /^diff$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /finalizar/i })).toBeNull();
  });

  it("lo que dijo un comando de la corrida anterior no queda pegado en la nueva", async () => {
    const write = (id: string) => ({
      id, sessionId: "ses_1", objective: id, surface: "chat", workspace: "/home/ana/mi-app",
      mode: "team", status: "completed", createdAt: 0, updatedAt: 0,
      tasks: [{ id: `${id}_t`, title: "Implementar y probar", agentId: "native-coder", status: "completed", mandatory: true }],
    });
    const onRunCommand = vi.fn(async () => "Cambios de la corrida A");
    const { rerender } = render(
      <ChatPanel {...BASE_PROPS} work={buildWork({ folder: "/home/ana/mi-app", activeRun: write("run_a") as never, onRunCommand })} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /ver cambios/i }));
    expect(await screen.findByText("Cambios de la corrida A")).toBeTruthy();

    rerender(<ChatPanel {...BASE_PROPS} work={buildWork({ folder: "/home/ana/mi-app", activeRun: write("run_b") as never, onRunCommand })} />);

    expect(screen.queryByText("Cambios de la corrida A")).toBeNull();
  });
});

describe("Work: las tareas al costado del chat (15/12)", () => {
  it("expandir el recuadro abre la columna de tareas al lado del chat, y cerrarla vuelve al chat entero", () => {
    const run = {
      id: "run_1",
      objective: "buscar en la carpeta",
      status: "completed",
      createdAt: 0,
      updatedAt: 8_000,
      tasks: [{ id: "t1", runId: "run_1", title: "Buscar en la carpeta", agentId: "a", status: "completed", dependsOn: [] }],
    } as unknown as NonNullable<WorkMode["activeRun"]>;
    const { container } = render(<ChatPanel {...BASE_PROPS} work={buildWork({ folder: "/home/ana/x", activeRun: run })} />);

    fireEvent.click(screen.getByRole("button", { name: "Ver las tareas" }));
    fireEvent.click(screen.getByRole("button", { name: "Abrir las tareas al costado" }));

    const pane = container.querySelector("[data-run-tasks-pane]");
    expect(pane).not.toBeNull();
    expect(screen.getByRole("list", { name: "Finalizado" }).textContent).toContain("Buscar en la carpeta");
    expect(screen.getByLabelText("draft")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cerrar las tareas" }));
    expect(container.querySelector("[data-run-tasks-pane]")).toBeNull();
  });

  it("en la Charla común no hay botón de expandir: no hay corrida", () => {
    render(<ChatPanel {...BASE_PROPS} />);
    expect(screen.queryByRole("button", { name: "Abrir las tareas al costado" })).toBeNull();
  });
});
