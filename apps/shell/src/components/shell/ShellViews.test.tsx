// @vitest-environment jsdom
import { act, fireEvent, cleanup, render as renderRaw } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ARGOS_COLORS, enterArgos, placeTab } from "../../app/argos";
import type { AgentKernelApi } from "../../hooks/useAgentKernel";
import type { ShellView } from "../ShellSidebar";
import { ShellViews } from "./ShellViews";


const render = renderRaw;


/**
 * `ShellViews` used to declare its Work-mode `useState` calls AFTER ten
 * early `if (activeView === ...) return ...` guards. Every view before that
 * point (home, radar, house, ...) returns calling ZERO of ShellViews' own
 * hooks, while chat/customize/editor/kernel/router call two (composerMode,
 * workFolder). React's hooks dispatcher treats a fiber whose last committed
 * render used zero hooks as if it were mounting again — so going from a
 * zero-hook view back to chat silently re-initializes those `useState`
 * calls instead of reusing them: picking Work mode, then bouncing through
 * Radar, would silently dump you back on the Chat tab with the choice
 * forgotten. No exception, no boundary to catch it — just the state
 * disappearing. Extracting the hooks into `useWorkMode`, called
 * unconditionally at the top of `ShellViews`, keeps the same hook count on
 * every render regardless of which view is active, so this can't happen.
 */

// Un solo chat (20/12): trabaja cuando hay una carpeta adjunta.
vi.mock("../../app/workFolder", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  pickWorkFolder: async () => "/home/ana/tienda",
  isPersonalWorkFolder: async () => false,
}));

vi.mock("../chat/ChatPanel", () => ({
  ChatPanel: (props: {
    work?: { mode: string; folder: string | null; onPickFolder: () => void };
    documentProject?: unknown;
    onAbort?: () => void;
    onCancelSpeech?: () => void;
  }) => (
    <div>
      <button type="button" onClick={() => props.onAbort?.()}>
        Detener
      </button>
      <button type="button" onClick={props.onCancelSpeech}>
        Cortar
      </button>
      <div
        data-testid="chat-panel"
        data-mode={props.work?.mode}
        data-folder={props.work?.folder ?? ""}
        data-document-project={props.documentProject ? "si" : ""}
      />
      <button type="button" onClick={() => props.work?.onPickFolder()}>
        Work
      </button>
    </div>
  ),
}));

vi.mock("../BubbleCompanion", () => ({
  BubbleCompanion: (props: { mode: string; proactiveNotifications?: unknown[] }) => (
    <div
      data-testid="bubble-companion"
      data-mode={props.mode}
      data-proactive={String(props.proactiveNotifications?.length ?? 0)}
    />
  ),
  VoiceOverlay: () => null,
}));

const botChatProps = vi.fn();
vi.mock("../bots/BotChatView", () => ({
  BotChatView: (props: unknown) => {
    botChatProps(props);
    return <div data-testid="bot-chat" />;
  },
}));

const editorProps = vi.fn();
vi.mock("../EditorPanel", () => ({
  EditorPanel: (props: { sessionTitle?: string | null }) => {
    editorProps(props);
    return <div data-testid="editor-panel">{props.sessionTitle}</div>;
  },
}));

vi.mock("../RadarPanel", () => ({
  RadarPanel: () => <div data-testid="radar-panel" />,
}));

vi.mock("../servers/DControlFrame", () => ({
  DControlFrame: (props: { onOpenSettings: () => void }) => (
    <button data-testid="d-control-frame" onClick={props.onOpenSettings} />
  ),
}));

const listProjects = vi.fn(async () => ({ projects: [] }));
vi.mock("../../app/projectsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../app/projectsApi")>()),
  listProjects: () => listProjects(),
}));

afterEach(() => cleanup());

function buildProps(activeView: ShellView) {
  const agentKernel: Pick<
    AgentKernelApi,
    "startCodingTeam" | "activeRun" | "phaseLabel" | "pendingApprovals" | "artifacts" | "runCommand"
  > = {
    startCodingTeam: vi.fn(async () => ({}) as never),
    activeRun: null,
    phaseLabel: "Sin ejecución",
    pendingApprovals: [],
    artifacts: [],
    runCommand: vi.fn(async () => ""),
  };

  return {
    activeView,
    setActiveView: vi.fn(),
    handleSelectView: vi.fn(),
    settings: { radarSweepSound: "off", bubbleDockedCorner: "bottom-right" },
    setSettings: vi.fn(),
    editorTheme: "dark",
    chat: { history: [], liveStats: null, model: "", baseUrl: "http://localhost:8082", isThinking: false, error: null, abort: vi.fn(), routing: null, startedAt: null },
    voice: { isListening: false, transcript: "", voiceError: null, cancelSpeech: vi.fn() },
    health: { llm: "up", voice: "up" },
    harband: { enabled: false },
    automationsApi: {},
    agentKernel,
    editorWorkspace: "",
    onEditorWorkspaceChange: vi.fn(),
    models: {
      chatModels: [],
      modelMode: "local",
      handleModeChange: vi.fn(),
      canUseRemoteModels: false,
      cloudStatusText: "",
      handleSelectModel: vi.fn(),
      selectedLocalModelId: undefined,
      selectedCloudModelId: undefined,
      handleSelectLocalModel: vi.fn(),
      handleSelectCloudModel: vi.fn(),
    },
    surface: {
      voiceMode: false,
      screenShareMode: false,
      handleVoiceToggle: vi.fn(),
      handleInterruptSpeech: vi.fn(),
      dictationMode: false,
      handleDictate: vi.fn(),
      setScreenShareMode: vi.fn(),
      handleCaptureScreen: vi.fn(),
      toggleRealtimeScreen: vi.fn(async () => undefined),
      handleCloseDaimonSurface: vi.fn(),
      realtimeActive: false,
      camera: { active: false, toggle: vi.fn(), stop: vi.fn(), frame: vi.fn() },
    },
    conversation: {
      handleSendMessage: vi.fn(async () => ""),
      handleClearChat: vi.fn(),
      handleRetryLastTurn: vi.fn(),
      handleRateMessage: vi.fn(async () => ({}) as never),
      handleEditMessage: vi.fn(),
    },
    inbox: {
      pendingTasks: [],
      handleAcceptTask: vi.fn(),
      proactiveNotifications: [],
      handleDismissProactive: vi.fn(),
      handleOpenProactive: vi.fn(),
    },
    presentation: {
      isSpeaking: false,
      bubbleState: "idle",
      visibleChatPhase: "idle",
      visibleChatPhaseLabel: "",
      activeAmplitude: 0,
    },
    visibleStreamingReply: "",
    sphereButton: () => null,
    onToggleCompanion: vi.fn(),
    onOpenShareChat: vi.fn(),
  } as any;
}

describe("ShellViews: el modo Work sobrevive al cambio de vista", () => {
  it("no revienta al ir de chat a radar y volver a chat, y conserva el estado de Work", async () => {
    const { getByTestId, getByText, rerender } = render(<ShellViews {...buildProps("chat")} />);
    expect(getByTestId("chat-panel").dataset.mode).toBe("chat");

    // Elegir Work antes de navegar a otra vista.
    await act(async () => {
      getByText("Work").click();
    });
    expect(getByTestId("chat-panel").dataset.mode).toBe("work");

    await act(async () => {
      rerender(<ShellViews {...buildProps("radar")} />);
    });
    expect(getByTestId("radar-panel")).toBeTruthy();

    expect(() => {
      rerender(<ShellViews {...buildProps("chat")} />);
    }).not.toThrow();
    // El bug: al volver, el composerMode se reiniciaba a "chat" porque el
    // `useState` vivía después de un `return` que la vista Radar sí pisaba.
    expect(getByTestId("chat-panel").dataset.mode).toBe("work");
  });
});

describe("ShellViews: el chat sin proyecto documental", () => {
  // Lucas, 28/10: sin el RAG andando, el renglón «Proyecto documental» debajo del input no
  // aporta nada. Vuelve, con otra forma, cuando el RAG esté listo.
  it("no le pasa el selector al chat ni pide la lista de proyectos", () => {
    listProjects.mockClear();
    const { getByTestId } = render(<ShellViews {...buildProps("chat")} />);
    expect(getByTestId("chat-panel").dataset.documentProject).toBe("");
    expect(listProjects).not.toHaveBeenCalled();
  });
});

describe("ShellViews: la charla de un bot", () => {
  it("le presta la voz de la app tal cual: cada botón a su acción", () => {
    const props = buildProps("bots");
    props.bots = { activeThread: "bot_1" };
    props.surface = {
      ...props.surface,
      voiceMode: false,
      dictationMode: true,
      stopVoice: vi.fn(),
      setVoiceTarget: vi.fn(),
    };
    props.presentation = { ...props.presentation, bubbleState: "listening", activeAmplitude: 0.4 };
    render(<ShellViews {...props} />);

    expect(botChatProps).toHaveBeenLastCalledWith({
      bots: props.bots,
      voice: {
        voiceMode: false,
        onToggleVoice: props.surface.handleVoiceToggle,
        stopVoice: props.surface.stopVoice,
        isDictating: true,
        onDictate: props.surface.handleDictate,
        setVoiceTarget: props.surface.setVoiceTarget,
        bubbleState: "listening",
        bubbleAmplitude: 0.4,
      },
    });
  });
});

describe("ShellViews: la vista Servidores", () => {
  it("dibuja D-Control y su aviso lleva a Cerebro → Conexiones", () => {
    const props = buildProps("servers" as ShellView);
    const { getByTestId } = render(<ShellViews {...props} />);
    act(() => {
      getByTestId("d-control-frame").click();
    });
    expect(props.handleSelectView).toHaveBeenCalledWith("kernel");
  });
});

describe("ShellViews: el acompañante en la web se ve en todas las vistas", () => {
  // Prenderlo desde Bots o Proyectos dejaba el botón activo y no se veía nada: la pantallita
  // sólo se dibujaba en la vista del chat.
  it.each(["bots", "projects", "radar", "kernel", "memory"] as ShellView[])("en %s, prendido, aparece", (view) => {
    const props = buildProps(view);
    props.surface = { ...props.surface, screenShareMode: true };
    const { getAllByTestId } = render(<ShellViews {...props} />);
    const companions = getAllByTestId("bubble-companion");
    expect(companions).toHaveLength(1);
    expect(companions[0]!.dataset.mode).toBe("screen-share");
  });

  it("fuera del chat, apagado, no dibuja nada", () => {
    const { queryByTestId } = render(<ShellViews {...buildProps("bots")} />);
    expect(queryByTestId("bubble-companion")).toBeNull();
  });

  it("en el chat sigue habiendo uno solo, con sus avisos", () => {
    const props = buildProps("chat");
    props.surface = { ...props.surface, screenShareMode: true };
    props.inbox = { ...props.inbox, proactiveNotifications: [{ id: "n1" }] };
    const { getAllByTestId } = render(<ShellViews {...props} />);
    const companions = getAllByTestId("bubble-companion");
    expect(companions).toHaveLength(1);
    expect(companions[0]!.dataset.proactive).toBe("1");
  });
});

describe("ShellViews: Detener corta también la voz", () => {
  // «No corta la voz avanzada por más que toque el stop»: mientras la respuesta sigue llegando,
  // en el lugar de los ojos está Detener, y sólo frenaba el texto: lo que ya sonaba seguía.
  it("el stop del chat calla a Daimon, no sólo frena el texto", () => {
    const props = buildProps("chat");
    const { getByText } = render(<ShellViews {...props} />);
    getByText("Detener").click();
    expect(props.surface.handleInterruptSpeech).toHaveBeenCalledTimes(1);
  });

  it("«Cortar» hace lo mismo con la voz avanzada prendida; leyendo un mensaje, sólo lo calla", () => {
    const props = buildProps("chat");
    const { getByText, rerender } = render(<ShellViews {...props} surface={{ ...props.surface, voiceMode: true }} />);
    getByText("Cortar").click();
    expect(props.surface.handleInterruptSpeech).toHaveBeenCalledTimes(1);
    expect(props.voice.cancelSpeech).not.toHaveBeenCalled();

    rerender(<ShellViews {...props} surface={{ ...props.surface, voiceMode: false }} />);
    getByText("Cortar").click();
    expect(props.surface.handleInterruptSpeech).toHaveBeenCalledTimes(1);
    expect(props.voice.cancelSpeech).toHaveBeenCalledTimes(1);
  });
});

describe("ShellViews: el modo Argos", () => {
  const session = (id: string, workspace: string) => ({ id, title: `Sesión ${id}`, workspace, surface: "editor", createdAt: 0, updatedAt: 0 });
  function editor() {
    const props = buildProps("editor");
    Object.assign(props.agentKernel, {
      sessions: [session("a", "repos/uno"), session("b", "repos/dos")],
      activeSessionId: "a",
      sideSessionIds: [],
      runs: [],
      busy: false,
      draftWorkspace: null,
      reviewedChecksumFor: () => null,
      selectSession: vi.fn(),
      renameSession: vi.fn(async () => {}),
    });
    return props;
  }
  type Actions = { argosColor: string | null; sessionActions: { argos: { active: boolean; toggle: () => void }; canMoveUp: boolean; canMoveDown: boolean } };
  const argos = () => (editorProps.mock.lastCall![0] as Actions).sessionActions.argos;

  it("apagado, el Editor queda como siempre; el ⋮ de la charla lo prende y lo apaga sin desmontarla", () => {
    localStorage.clear();
    const { queryByRole, getByTestId } = render(<ShellViews {...editor()} />);
    const panel = getByTestId("editor-panel");
    expect(queryByRole("tablist", { name: "Sesiones en curso" })).toBeNull();
    expect(argos().active).toBe(false);

    act(() => argos().toggle());
    expect(queryByRole("tablist", { name: "Sesiones en curso" })).toBeTruthy();
    expect(queryByRole("tab", { name: "Sesión a, uno" })).toBeTruthy();
    // La misma charla: desmontarla perdía la terminal, el Navegador y lo que se estaba escribiendo.
    expect(getByTestId("editor-panel")).toBe(panel);
    expect(argos().active).toBe(true);

    act(() => argos().toggle());
    expect(queryByRole("tablist", { name: "Sesiones en curso" })).toBeNull();
    expect(getByTestId("editor-panel")).toBe(panel);
  });

  it("el tablero lleva a Daimon: le habla a la Charla, llama por la sesión que espera un permiso y sale como desde la barra", () => {
    localStorage.clear();
    const props = editor();
    props.agentKernel.runs = [{ id: "r", sessionId: "b", status: "waiting_approval", updatedAt: 1 }] as never;
    type Link = { out: boolean; onSend: unknown; onToggleOut: unknown; asking: { id: string }[]; onGo: (id: string) => void };
    const link = () => (editorProps.mock.lastCall![0] as { argosDaimon: Link | null }).argosDaimon;
    render(<ShellViews {...props} />);
    expect(link()).toBeNull();
    act(() => argos().toggle());
    expect(link()!.asking.map(({ id }) => id)).toEqual(["b"]);
    expect(link()!.out).toBe(false);
    expect(link()!.onSend).toBe(props.conversation.handleSendMessage);
    expect(link()!.onToggleOut).toBe(props.onToggleCompanion);
    link()!.onGo("b");
    expect(props.agentKernel.selectSession).toHaveBeenCalledWith("b");
    act(() => argos().toggle());
  });

  it("el tablero lleva el color de la sesión del frente, y la pestaña le cambia el nombre de verdad", () => {
    localStorage.clear();
    placeTab("b");
    enterArgos("a");
    const props = editor();
    const { getByRole } = render(<ShellViews {...props} />);
    const color = () => (editorProps.mock.lastCall![0] as Actions).argosColor;
    expect(color()).toBe(ARGOS_COLORS[1]);
    fireEvent.doubleClick(getByRole("tab", { name: "Sesión a, uno" }));
    fireEvent.change(getByRole("textbox"), { target: { value: "Precios" } });
    fireEvent.keyDown(getByRole("textbox"), { key: "Enter" });
    expect(props.agentKernel.renameSession).toHaveBeenCalledWith("a", "Precios");
    act(() => argos().toggle());
    expect(color()).toBeNull();
  });

  it("en Argos el ⋮ no ofrece moverla en la lista: ahí va en el orden de las pestañas", () => {
    localStorage.clear();
    const props = editor();
    Object.assign(props.agentKernel, { sessions: [session("a", "repos/uno"), session("b", "repos/uno")] });
    render(<ShellViews {...props} />);
    const moves = () => {
      const { canMoveUp, canMoveDown } = (editorProps.mock.lastCall![0] as Actions).sessionActions;
      return [canMoveUp, canMoveDown];
    };
    expect(moves()).toEqual([false, true]);
    act(() => argos().toggle());
    expect(moves()).toEqual([false, false]);
  });

  it("elegir una pestaña abre esa sesión en su carpeta", () => {
    localStorage.clear();
    enterArgos("a");
    placeTab("b");
    const props = editor();
    const { getByRole } = render(<ShellViews {...props} />);
    act(() => getByRole("tab", { name: "Sesión b, dos" }).click());
    expect(props.agentKernel.selectSession).toHaveBeenCalledWith("b");
    expect(props.onEditorWorkspaceChange).toHaveBeenCalledWith("repos/dos");
  });
});
