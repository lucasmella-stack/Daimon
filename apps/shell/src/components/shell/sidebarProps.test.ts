import { describe, expect, it, vi } from "vitest";
import type { AgentSessionSummary } from "@daimon/core";

import { buildSidebarProps, type SidebarPropsInput } from "./sidebarProps";
import type { AgentKernelApi } from "../../hooks/useAgentKernel";
import type { BotsApi } from "../../hooks/useBots";
import type { UseChatHistoryResult } from "../../hooks/useChatHistory";
import type { ConversationLifecycleApi } from "../../hooks/useConversationLifecycle";
import type { EditorTheme } from "../../hooks/useEditorTheme";
import type { ProactiveInboxApi } from "../../hooks/useProactiveInbox";
import type { PwaApi } from "../../hooks/usePwa";
import type { DaimonSettings } from "../../app/settingsTypes";

function session(id: string, workspace: string): AgentSessionSummary {
  return {
    id,
    title: id,
    workspace,
    surface: "editor",
    createdAt: 0,
    updatedAt: 0,
  };
}

function build(overrides: Partial<SidebarPropsInput> = {}) {
  const kernel = {
    sessions: [session("s1", "repos/daimon"), session("s2", "")],
    activeSessionId: "s1",
    busy: false,
    phaseLabel: "Sin ejecución",
    selectSession: vi.fn(),
    newSession: vi.fn(async () => undefined),
    renameSession: vi.fn(),
    setSessionFlags: vi.fn(),
    deleteSession: vi.fn(),
  } as unknown as AgentKernelApi;
  const onEditorWorkspaceChange = vi.fn();
  const setSettings = vi.fn();

  const props = buildSidebarProps({
    activeView: "chat",
    harband: { enabled: false } as SidebarPropsInput["harband"],
    health: { llm: "up" } as SidebarPropsInput["health"],
    hostCloud: null,
    chatRoute: null,
    pwa: {} as PwaApi,
    inbox: { pendingTasks: [], handleAcceptTask: vi.fn() } as unknown as ProactiveInboxApi,
    conversation: {
      handleNewChat: vi.fn(),
      handleSelectConversation: vi.fn(),
      handleDeleteConversation: vi.fn(),
    } as unknown as ConversationLifecycleApi,
    chatHistory: {
      conversations: [],
      activeConversationId: null,
      togglePin: vi.fn(),
      renameConversation: vi.fn(),
      updateConversationAppearance: vi.fn(),
    } as unknown as UseChatHistoryResult,
    agentKernel: kernel,
    auth: { session: null, signOut: vi.fn() },
    editorTheme: "dark" as EditorTheme,
    companion: { active: false, onToggle: vi.fn() },
    bots: { available: false, bots: [], archived: [], activeThread: "daimon", selectThread: vi.fn() } as unknown as BotsApi,
    editorWorkspace: "repos/actual",
    onEditorWorkspaceChange,
    setSettings,
    ...overrides,
  });

  return { props, kernel, onEditorWorkspaceChange, setSettings };
}

describe("buildSidebarProps: sesiones del agente", () => {
  it("elegir una sesión la activa y mueve el editor a su carpeta", () => {
    const { props, kernel, onEditorWorkspaceChange } = build();
    props.onSelectAgentSession?.("s1");
    expect(kernel.selectSession).toHaveBeenCalledWith("s1");
    expect(onEditorWorkspaceChange).toHaveBeenCalledWith("repos/daimon");
  });

  it("una sesión sin carpeta (cadena vacía) igual la aplica", () => {
    const { props, onEditorWorkspaceChange } = build();
    props.onSelectAgentSession?.("s2");
    expect(onEditorWorkspaceChange).toHaveBeenCalledWith("");
  });

  it("una sesión desconocida no toca la carpeta del editor", () => {
    const { props, kernel, onEditorWorkspaceChange } = build();
    props.onSelectAgentSession?.("no-existe");
    expect(kernel.selectSession).toHaveBeenCalledWith("no-existe");
    expect(onEditorWorkspaceChange).not.toHaveBeenCalled();
  });

  it("la sesión nueva nace en la carpeta abierta ahora", () => {
    const { props, kernel } = build();
    props.onNewAgentSession?.();
    expect(kernel.newSession).toHaveBeenCalledWith("repos/actual");
  });
});

describe("buildSidebarProps: tema y sesión", () => {
  it("el botón de la barra sólo conoce claro/oscuro: un filtro Monokai se lee como su superficie", () => {
    expect(build({ editorTheme: "monokai-light" as EditorTheme }).props.editorTheme).toBe("light");
    expect(build({ editorTheme: "monokai" as EditorTheme }).props.editorTheme).toBe("dark");
  });

  it("el toggle invierte el tema resuelto, no el guardado", () => {
    const { props, setSettings } = build({ editorTheme: "monokai" as EditorTheme });
    props.onToggleTheme?.();
    const [update] = setSettings.mock.calls[0] as [(s: DaimonSettings) => DaimonSettings];
    // 'monokai' no es 'light', así que el toggle pide 'light'.
    expect(update({ editorTheme: "monokai" } as DaimonSettings).editorTheme).toBe("light");

    const light = build({ editorTheme: "light" as EditorTheme });
    light.props.onToggleTheme?.();
    const [toDark] = light.setSettings.mock.calls[0] as [(s: DaimonSettings) => DaimonSettings];
    expect(toDark({ editorTheme: "light" } as DaimonSettings).editorTheme).toBe("dark");
  });

  it("sin sesión no hay usuario en la barra", () => {
    expect(build().props.authUser).toBeNull();
  });
});

describe("buildSidebarProps: bots", () => {
  const ecobot = { id: "bot_1", name: "Ecobot", archived: false };
  const viejo = { id: "bot_2", name: "Viejo", archived: true };

  it("con el host sin bots la barra no recibe nada que dibujar", () => {
    expect(build().props.bots).toBeUndefined();
    const loading = { available: null, bots: [], archived: [], activeThread: "daimon", selectThread: vi.fn() };
    expect(build({ bots: loading as unknown as BotsApi }).props.bots).toBeUndefined();
  });

  it("con bots disponibles pasa la lista, los archivados y el hilo abierto", () => {
    const selectThread = vi.fn();
    const creator = { id: "daimon", name: "Mr. Bot Boss", last_message: "", last_at: "" };
    const bots = { available: true, bots: [ecobot], archived: [viejo], creator, activeThread: "bot_1", selectThread };
    const { props } = build({ bots: bots as unknown as BotsApi });

    expect(props.bots?.list).toEqual([ecobot]);
    expect(props.bots?.archived).toEqual([viejo]);
    expect(props.bots?.creator).toEqual(creator);
    expect(props.bots?.activeThread).toBe("bot_1");
    props.bots?.onSelectThread("bot_2");
    expect(selectThread).toHaveBeenCalledWith("bot_2");
  });
});
