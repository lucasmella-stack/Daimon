// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render as renderRaw, screen } from "@testing-library/react";
import type { ComponentProps } from "react";

import { setBrainTab } from "../../hooks/useBrainTab";
import type { ShellView } from "../ShellSidebar";
import { ShellViews } from "./ShellViews";


const render = renderRaw;


/**
 * "Agregar modelos" es una decisión de la máquina: termina en Cerebro →
 * Kernel, donde vive el selector y el campo de la key (Modelos dejó de ser
 * una pestaña propia; su contenido se mudó adentro de Kernel). Cada
 * superficie que muestra un selector de modelo cablea su propio
 * `onManageModels`, así que el destino se prueba superficie por superficie.
 */

vi.mock("../../hooks/useBrainTab", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useBrainTab")>()),
  setBrainTab: vi.fn(),
}));

vi.mock("../chat/ChatPanel", () => ({
  ChatPanel: ({ onManageModels }: { onManageModels?: () => void }) => (
    <button type="button" data-testid="manage-models" onClick={onManageModels}>
      Agregar modelos
    </button>
  ),
}));

const editorProps = vi.hoisted(() => ({
  sessionActions: undefined as undefined | { onDelete: () => void },
  mounted: [] as { sessionTitle?: string | null; sessionActions?: { onDelete: () => void }; onClose?: () => void; rememberWorkspace?: boolean }[],
  // Montajes de verdad (no renders): desmontar un chat le mata la terminal y el Navegador.
  mounts: 0,
}));

vi.mock("../EditorPanel", async () => {
  const { useEffect } = await import("react");
  return {
    EditorPanel: (props: { onManageModels?: () => void; sessionActions?: { onDelete: () => void }; sessionTitle?: string | null; onClose?: () => void; rememberWorkspace?: boolean }) => {
      const { onManageModels, sessionActions } = props;
      editorProps.sessionActions = sessionActions;
      editorProps.mounted.push(props);
      useEffect(() => {
        editorProps.mounts += 1;
      }, []);
      return (
        <button type="button" data-testid="manage-models" onClick={onManageModels}>
          Agregar modelos
        </button>
      );
    },
  };
});

const notifyMock = vi.hoisted(() => vi.fn());
vi.mock("../../app/notify", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../app/notify")>()),
  notify: notifyMock,
}));

vi.mock("../../hooks/useInstallRoot", () => ({ useInstallRoot: () => "" }));

vi.mock("../BubbleCompanion", () => ({
  BubbleCompanion: () => <div data-testid="bubble-companion" />,
  VoiceOverlay: () => null,
}));

type ShellViewsProps = ComponentProps<typeof ShellViews>;

function buildProps(activeView: ShellView, handleSelectView: () => void): ShellViewsProps {
  return {
    activeView,
    setActiveView: vi.fn(),
    handleSelectView,
    settings: { radarSweepSound: "off", bubbleDockedCorner: "bottom-right" },
    setSettings: vi.fn(),
    editorTheme: "dark",
    chat: {
      history: [],
      liveStats: null,
      model: "",
      baseUrl: "http://localhost:8082",
      isThinking: false,
      error: null,
      abort: vi.fn(),
      routing: null,
      startedAt: null,
    },
    voice: { isListening: false, transcript: "", voiceError: null, cancelSpeech: vi.fn() },
    health: { llm: "up", voice: "up" },
    harband: { enabled: false },
    automationsApi: {},
    agentKernel: {
      sideSessionIds: [],
      sessions: [],
      reviewedChecksumFor: () => null,
      startCodingTeam: vi.fn(),
      activeRun: null,
      phaseLabel: "Sin ejecución",
      pendingApprovals: [],
      artifacts: [],
      runCommand: vi.fn(),
    },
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
      dictationMode: false,
      handleDictate: vi.fn(),
      setScreenShareMode: vi.fn(),
      handleCaptureScreen: vi.fn(),
      toggleRealtimeScreen: vi.fn(),
      handleCloseDaimonSurface: vi.fn(),
      realtimeActive: false,
      camera: { active: false, toggle: vi.fn(), stop: vi.fn(), frame: vi.fn() },
    },
    conversation: {
      handleSendMessage: vi.fn(),
      handleClearChat: vi.fn(),
      handleRetryLastTurn: vi.fn(),
      handleRateMessage: vi.fn(),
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
    onOpenShareChat: vi.fn(),
  } as unknown as ShellViewsProps;
}

afterEach(() => {
  cleanup();
  vi.mocked(setBrainTab).mockClear();
});

describe("ShellViews: administrar modelos lleva al Cerebro", () => {
  // Cada superficie con selector de modelo va acá. Si mañana aparece una
  // tercera, sumarla a la lista y el destino queda cubierto igual.
  const surfaces: ShellView[] = ["chat", "editor"];

  it.each(surfaces)("desde %s abre la pestaña Modelos del Cerebro (ahí viven los modelos desde el 30/9)", (view) => {
    const handleSelectView = vi.fn();
    render(<ShellViews {...buildProps(view, handleSelectView)} />);

    screen.getByTestId("manage-models").click();

    expect(vi.mocked(setBrainTab)).toHaveBeenCalledWith("models");
    expect(handleSelectView).toHaveBeenCalledWith("kernel");
  });
});

describe("ShellViews: el ⋮ de la barra del chat no se traga los errores", () => {
  it("si el host rechaza borrar la sesión, se avisa", async () => {
    const props = buildProps("editor", vi.fn());
    const session = { id: "s1", title: "Una", workspace: "", surface: "editor", createdAt: 0, updatedAt: 0 };
    Object.assign(props.agentKernel, {
      sessions: [session],
      runs: [],
      activeSessionId: "s1",
      deleteSession: vi.fn().mockRejectedValue(new Error("Hay una ejecución activa en esta sesión")),
    });
    render(<ShellViews {...props} />);

    editorProps.sessionActions?.onDelete();

    await vi.waitFor(() =>
      expect(notifyMock).toHaveBeenCalledWith(expect.stringContaining("Hay una ejecución activa"), "error"),
    );
  });
});

describe("ShellViews: vista dividida", () => {
  const left = { id: "s1", title: "Izquierda", workspace: "", surface: "editor", createdAt: 0, updatedAt: 0 };
  const right = { id: "s2", title: "Derecha", workspace: "", surface: "editor", createdAt: 0, updatedAt: 0 };

  it("con una sesión a la derecha hay dos chats", () => {
    editorProps.mounted = [];
    const props = buildProps("editor", vi.fn());
    Object.assign(props.agentKernel, { sessions: [left, right], runs: [], activeSessionId: "s1", sideSessionIds: ["s2"] });
    render(<ShellViews {...props} />);
    const titles = editorProps.mounted.map((p) => p.sessionTitle);
    expect(titles).toContain("Izquierda");
    expect(titles).toContain("Derecha");
    // Sólo la izquierda guarda su carpeta para el próximo arranque.
    const remembers = (title: string) => editorProps.mounted.find((p) => p.sessionTitle === title)?.rememberWorkspace;
    expect(remembers("Izquierda")).not.toBe(false);
    expect(remembers("Derecha")).toBe(false);
  });

  it("abrir y cerrar la vista dividida no desmonta el chat de la izquierda", () => {
    const props = buildProps("editor", vi.fn());
    Object.assign(props.agentKernel, { sessions: [left, right], runs: [], activeSessionId: "s1", sideSessionIds: [] });
    const { rerender } = render(<ShellViews {...props} />);
    editorProps.mounts = 0;
    rerender(<ShellViews {...props} agentKernel={{ ...props.agentKernel, sideSessionIds: ["s2"] }} />);
    // Sólo se monta el de la derecha.
    expect(editorProps.mounts).toBe(1);
    rerender(<ShellViews {...props} agentKernel={{ ...props.agentKernel, sideSessionIds: [] }} />);
    expect(editorProps.mounts).toBe(1);
  });

  it("borrar la sesión de la derecha cierra la vista", async () => {
    editorProps.mounted = [];
    const props = buildProps("editor", vi.fn());
    const closeSplit = vi.fn();
    Object.assign(props.agentKernel, {
      sessions: [left, right],
      runs: [],
      activeSessionId: "s1",
      sideSessionIds: ["s2"],
      closeSplit,
      deleteSession: vi.fn().mockResolvedValue(undefined),
    });
    render(<ShellViews {...props} />);
    const rightPanel = [...editorProps.mounted].reverse().find((p) => p.sessionTitle === "Derecha");
    rightPanel?.sessionActions?.onDelete();
    await vi.waitFor(() => expect(closeSplit).toHaveBeenCalled());
  });
});
