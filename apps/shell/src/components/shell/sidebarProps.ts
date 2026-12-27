import { openSession } from './openSession';
import type { Dispatch, SetStateAction } from "react";

import type { HarbandStatus } from "../../harband/types";
import type { HealthState } from "../../hooks/useHealth";
import type { EscalationMode, HostCloudStatus } from "../../hooks/useHost";
import type { AgentKernelApi } from "../../hooks/useAgentKernel";
import type { BotsApi } from "../../hooks/useBots";
import type { UseAuthSessionResult } from "../../hooks/useAuthSession";
import type { UseChatHistoryResult } from "../../hooks/useChatHistory";
import type { ConversationLifecycleApi } from "../../hooks/useConversationLifecycle";
import { toggledSurfaceTheme } from "../../app/themes";
import { surfaceTheme, type EditorTheme } from "../../hooks/useEditorTheme";
import type { ProactiveInboxApi } from "../../hooks/useProactiveInbox";
import type { PwaApi } from "../../hooks/usePwa";
import type { DaimonSettings } from "../../app/settingsTypes";
import type { ShellSidebarProps, ShellView } from "../ShellSidebar";
import type { UsedModel } from "../kernel/KernelSidebarStatus";
import type { VoiceProfile } from "../../voice/index.js";

export interface SidebarPropsInput {
  activeView: ShellView;
  harband: HarbandStatus;
  /** Estado de los servicios locales (el mismo sondeo que usa todo el shell). */
  health: HealthState;
  /** La conexión de nube activa del host (`useHost().cloud`). */
  hostCloud: HostCloudStatus | null;
  /** Quién contesta el chat según el host; null si no lo informó. */
  chatRoute: EscalationMode | null;
  /** El modelo elegido en el chat, para «En uso»; null mientras no se sabe. */
  chatModel?: UsedModel | null;
  /** El perfil de voz activo, para la línea Voz de «Conectado». */
  voiceProfile?: VoiceProfile | null;
  pwa: PwaApi;
  inbox: ProactiveInboxApi;
  conversation: ConversationLifecycleApi;
  chatHistory: UseChatHistoryResult;
  agentKernel: AgentKernelApi;
  auth: Pick<UseAuthSessionResult, "session" | "signOut">;
  editorTheme: EditorTheme;
  editorWorkspace: string;
  onEditorWorkspaceChange: (workspace: string) => void;
  setSettings: Dispatch<SetStateAction<DaimonSettings>>;
  /** Daimon afuera, en la pantallita flotante (el acompañante). */
  companion: { active: boolean; onToggle: () => void };
  /** Los bots del host; con el host sin bots la barra no los dibuja. */
  bots: BotsApi;
  /** En qué anda el chat abierto: contestando, o si su último turno falló (ícono a la derecha en la lista). */
  chatTurn?: "working" | "failed" | null;
}

/**
 * Todo lo que la barra lateral necesita, sin `onSelectView`: el escritorio y el
 * cajón del móvil comparten estas props y cada uno pasa su propia selección de
 * vista (en el móvil, además, cierra el cajón).
 */
export function buildSidebarProps({
  chatTurn = null,
  activeView,
  harband,
  health,
  hostCloud,
  chatRoute,
  chatModel = null,
  voiceProfile = null,
  pwa,
  inbox,
  conversation,
  chatHistory,
  agentKernel,
  auth,
  editorTheme,
  editorWorkspace,
  onEditorWorkspaceChange,
  setSettings,
  companion,
  bots,
}: SidebarPropsInput): Omit<ShellSidebarProps, "onSelectView"> {
  return {
    activeView,
    harband,
    health,
    hostCloud,
    chatRoute,
    chatModel,
    voiceProfile,
    pwa,
    pendingTasks: inbox.pendingTasks,
    onNewChat: conversation.handleNewChat,
    companionActive: companion.active,
    onToggleCompanion: companion.onToggle,
    bots: bots.available
      ? {
          list: bots.bots,
          archived: bots.archived,
          creator: bots.creator,
          activeThread: bots.activeThread,
          onSelectThread: bots.selectThread,
          onArchive: bots.archive,
          onRestore: bots.restore,
          onDelete: bots.remove,
        }
      : undefined,
    agentSessions: agentKernel.sessions,
    activeAgentSessionId: agentKernel.activeSessionId,
    agentBusy: agentKernel.busy,
    agentRuns: agentKernel.runs,
    onSelectAgentSession: (id: string) => openSession(agentKernel, onEditorWorkspaceChange, id),
    // El «+» de cada repositorio crea la sesión ahí; sin argumento, en el proyecto abierto.
    onNewAgentSession: (workspace?: string) => void agentKernel.newSession(workspace ?? editorWorkspace),
    onRenameAgentSession: agentKernel.renameSession,
    onSetAgentSessionFlags: agentKernel.setSessionFlags,
    onOpenAgentSessionSplit: agentKernel.openSplit,
    sideAgentSessionIds: agentKernel.sideSessionIds,
    onDeleteAgentSession: agentKernel.deleteSession,
    onAcceptTask: inbox.handleAcceptTask,
    conversations: chatHistory.conversations,
    activeConversationId: chatHistory.activeConversationId,
    conversationTurn: chatTurn && chatHistory.activeConversationId ? { id: chatHistory.activeConversationId, state: chatTurn } : null,
    onSelectConversation: conversation.handleSelectConversation,
    onDeleteConversation: conversation.handleDeleteConversation,
    onTogglePinConversation: chatHistory.togglePin,
    onRenameConversation: chatHistory.renameConversation,
    onUpdateConversationAppearance: chatHistory.updateConversationAppearance,
    authUser: auth.session?.user ?? null,
    onSignOut: auth.signOut,
    // The sidebar toggle only knows light/dark; a Monokai filter reads as its surface.
    editorTheme: surfaceTheme(editorTheme),
    onToggleTheme: () =>
      setSettings((s) => ({ ...s, editorTheme: toggledSurfaceTheme(editorTheme) })),
  };
}
