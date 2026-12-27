import { lazy, Suspense, useState } from "react";
import type { Dispatch, ReactNode, SetStateAction } from "react";

import type { BubblePresentation } from "../../app/bubblePresentation";
import type { ConnectorId } from "../../app/connectors";
import { acceptsPrevious, readRunMode, runModeFor } from "../../app/runMode";
import { earlierRunsOf } from "../../app/earlierRuns";
import { useApprovalAlert } from "../../hooks/useApprovalAlert";
import type { DaimonSettings } from "../../app/settingsTypes";
import type { HarbandStatus } from "../../harband/types";
import type { AutomationsApi } from "../../hooks/useAutomations";
import type { AgentKernelApi } from "../../hooks/useAgentKernel";
import type { BotsApi } from "../../hooks/useBots";
import type { ChatHookResult } from "../../hooks/useChat";
import type { ConversationLifecycleApi } from "../../hooks/useConversationLifecycle";
import { toggledSurfaceTheme } from "../../app/themes";
import { surfaceTheme, type EditorTheme } from "../../hooks/useEditorTheme";
import type { HealthState } from "../../hooks/useHealth";
import type { HostState } from "../../hooks/useHost";
import type { ModelSelectionApi } from "../../hooks/useModelSelection";
import type { ProactiveInboxApi } from "../../hooks/useProactiveInbox";
import type { VoiceOrchestrationApi } from "../../hooks/useVoiceOrchestration";
import type { VoiceHookResult } from "../../hooks/useVoiceTypes";
import { setBrainTab } from "../../hooks/useBrainTab";
import { useWorkMode } from "../../hooks/useWorkMode";
import type { ShellView } from "../ShellSidebar";
import { BubbleCompanion, type BubbleMode } from "../BubbleCompanion";
import { ChatPanel } from "../chat/ChatPanel";
import { EditorPanel } from "../EditorPanel";
import { MisMemFrame } from "../memory/MisMemFrame";
import { DControlFrame } from "../servers/DControlFrame";
import { ProjectsPanel } from "../projects/ProjectsPanel";
import { ViewErrorBoundary } from "../ViewErrorBoundary";
import { BotChatView } from "../bots/BotChatView";
import { canMove, movePatches, moveGroup } from "../../app/sessionOrder";
import { groupSessionsByRepo } from "../../app/shell/repoTree";
import { notify } from "../../app/notify";
import { useInstallRoot } from "../../hooks/useInstallRoot";
import { useDesktopOpeners } from "../../app/desktopOpeners";
import { openerActions } from "../editor/sessionMenu";
import { useRunSnapshot } from "../../hooks/useRunSnapshot";
import { sessionsAsking } from "../../app/sessionStatus";
import { argosColorOf, isArgosTab, toggleArgos, useArgos } from "../../app/argos";
import { ArgosTabs } from "../editor/ArgosTabs";
import { openSession } from "./openSession";
import { SessionColumns, type SessionColumn } from "../editor/SessionColumns";
import { ModelSelect } from "../editor/ModelSelect";
import { VoiceEyesButton } from "../composer/VoiceEyesButton";
import { useHayCampana } from "./AvisosCampana";
import { servedLocalModel } from "../../app/models";
import type { AgentSessionSummary } from "@daimon/core";
import type { ChatSessionActions } from "../editor/ChatToolbar";
import type { ComponentProps } from "react";
import type { PaneId } from "../../app/paneStack";
import { messageOf } from "../../app/errorText";

/** La clave de la columna de la sesión activa (la primera). */
const PRIMARY = "primary";
/** Las columnas de al lado arrancan sin paneles: se abren con sus íconos (no entran todas con Resumen). */
const NO_PANES: PaneId[] = [];

/** Lo que todas las columnas reciben igual (modelos, dictado, conexiones). */
type SharedEditorProps = Pick<
  ComponentProps<typeof EditorPanel>,
  | "theme" | "models" | "modelId" | "onSelectModel" | "selectedLocalModelId" | "selectedCloudModelId"
  | "onSelectLocalModel" | "onSelectCloudModel" | "modelMode" | "onModeChange" | "remoteReady"
  | "cloudStatusText" | "onManageModels" | "onDictate" | "isDictating" | "onConnect" | "runs"
  | "onNewSession" | "onOpenRemote"
>;

/**
 * Una sesión abierta al lado de la activa, con su corrida y su foto propias. Un pedido escrito acá
 * crea su sesión nueva en esta misma columna.
 */
function SideSessionColumn({
  session,
  agentKernel,
  shared,
  actions,
  onPanelOpenChange,
  browserAllowed,
  onClaimBrowser,
}: {
  session: AgentSessionSummary;
  agentKernel: AgentKernelApi;
  shared: SharedEditorProps;
  actions?: ChatSessionActions;
  onPanelOpenChange: (open: boolean) => void;
  browserAllowed: boolean;
  onClaimBrowser: () => void;
}) {
  const run = agentKernel.runs.find((item) => item.sessionId === session.id) ?? null;
  const snapshot = useRunSnapshot(run);
  return (
    <EditorPanel
      {...shared}
      onStartTeam={(text, workspace, attachmentIds, choice) =>
        agentKernel
          // `run` es la última corrida de esta sesión: con una, «dale» acepta lo que propuso.
          .startCodingTeam(text, workspace, attachmentIds, choice, runModeFor(text, readRunMode(), run !== null), {
            column: session.id,
            sessionId: session.id,
            accepts: acceptsPrevious(text, run !== null),
          })
          .then(() => undefined)
      }
      onAgentCommand={(command) => agentKernel.runCommandFor(run, command)}
      activeRun={run}
      earlierRuns={earlierRunsOf(agentKernel.runs, session.id, run?.id)}
      pendingApprovals={snapshot.approvals}
      runNotice={snapshot.notice}
      artifacts={snapshot.artifacts}
      runTasks={snapshot.tasks}
      onDiffReviewed={(checksum) => {
        if (run) agentKernel.markDiffReviewedFor(run.id, checksum);
      }}
      reviewedChecksum={agentKernel.reviewedChecksumFor(run?.id ?? null)}
      activeSessionId={session.id}
      sessionTitle={session.title}
      activeSession={session}
      rememberWorkspace={false}
      sessionActions={actions}
      onClose={() => agentKernel.closeSplit(session.id)}
      browserAllowed={browserAllowed}
      onClaimBrowser={onClaimBrowser}
      onPanelOpenChange={onPanelOpenChange}
      switcher={{ sessions: agentKernel.sessions, onPick: (id) => agentKernel.openSplit(id, { replace: session.id }) }}
      initialPanes={NO_PANES}
    />
  );
}

// Superficies fuera del Workbench: se cargan bajo demanda para que el perfil
// de lanzamiento no las importe ni las pague en el bundle inicial. En `full`
// siguen disponibles exactamente igual, solo que en su propio chunk.
const AutomationsPanel = lazy(() =>
  import("../AutomationsPanel").then((m) => ({ default: m.AutomationsPanel })),
);
const CustomizePanel = lazy(() =>
  import("../CustomizePanel").then((m) => ({ default: m.CustomizePanel })),
);
const HarbandSoonView = lazy(() =>
  import("../HarbandSoonView").then((m) => ({ default: m.HarbandSoonView })),
);
const HousePanel = lazy(() =>
  import("../HousePanel").then((m) => ({ default: m.HousePanel })),
);
const BrainViews = lazy(() =>
  import("../kernel/BrainViews").then((m) => ({ default: m.BrainViews })),
);
const RadarPanel = lazy(() =>
  import("../RadarPanel").then((m) => ({ default: m.RadarPanel })),
);
const RouterPanel = lazy(() =>
  import("../RouterPanel").then((m) => ({ default: m.RouterPanel })),
);

function LazyPanelFallback() {
  return (
    <div className="flex h-full items-center justify-center text-xs text-ink-faint">
      <span className="animate-pulse">Cargando...</span>
    </div>
  );
}

interface ShellViewsProps {
  activeView: ShellView;
  setActiveView: Dispatch<SetStateAction<ShellView>>;
  handleSelectView: (view: ShellView) => void;
  settings: DaimonSettings;
  setSettings: Dispatch<SetStateAction<DaimonSettings>>;
  editorTheme: EditorTheme;
  chat: ChatHookResult;
  voice: VoiceHookResult;
  health: HealthState;
  harband: HarbandStatus;
  automationsApi: AutomationsApi;
  agentKernel: AgentKernelApi;
  bots: BotsApi;
  editorWorkspace: string;
  onEditorWorkspaceChange: (workspace: string) => void;
  models: ModelSelectionApi;
  host: HostState;
  surface: VoiceOrchestrationApi;
  conversation: ConversationLifecycleApi;
  inbox: ProactiveInboxApi;
  presentation: BubblePresentation;
  visibleStreamingReply: string;
  /** The clickable voice sphere App injects at different scales. */
  sphereButton: (size: number) => ReactNode;
  /** Sacar a Daimon de la app o guardarlo: lo mismo que su ítem en la barra. */
  onToggleCompanion: () => void;
  onOpenShareChat: () => void;
  /** El `+` del editor abre Ajustes en un complemento. */
  onConnect: (id: ConnectorId) => void;
  /** El complemento que se eligió en el `+`, marcado en Kernel → Conexiones. */
  connectorFocus: ConnectorId | null;
}

/**
 * The view switch for the shell's main area: which panel renders for the
 * active view, each wrapped in its scroll chrome and error boundary. State
 * stays in App's hooks — this component only lays them out.
 */
function ActiveView({
  activeView,
  setActiveView,
  handleSelectView,
  settings,
  setSettings,
  editorTheme,
  chat,
  voice,
  health,
  harband,
  automationsApi,
  agentKernel,
  bots,
  editorWorkspace,
  onEditorWorkspaceChange,
  models,
  host,
  surface,
  conversation,
  inbox,
  presentation,
  visibleStreamingReply,
  sphereButton,
  onToggleCompanion,
  onOpenShareChat,
  onConnect,
  connectorFocus,
}: ShellViewsProps) {
  // Must run unconditionally, before any of the early returns below: this
  // component branches per view, and hooks called after a conditional return
  // change count across renders the moment the active view changes.
  const workMode = useWorkMode(agentKernel, editorWorkspace, {
    mode: models.modelMode,
    canUseRemoteModels: models.canUseRemoteModels,
    cloudModelId: models.selectedCloudModelId,
  }, conversation.threadEpoch);
  // Un permiso pendiente suena y, con la ventana atrás, la app pide atención.
  useApprovalAlert(agentKernel.pendingApprovals);
  // Para agrupar las sesiones como la lista (el ⋮ de la barra del chat las mueve).
  const installRoot = useInstallRoot();
  const argos = useArgos();
  const desktopOpeners = useDesktopOpeners();
  // Columnas de sesiones: quién tiene el navegador embebido (hay uno solo en la ventana).
  // `PRIMARY` es la columna de la sesión activa; las otras, por el id de su sesión.
  const [browserOwner, setBrowserOwner] = useState<string | null>(null);

  if (activeView === "memory") {
    return (
      <ViewErrorBoundary viewName="misMEM">
        <div className="flex min-h-0 flex-1 flex-col">
          <MisMemFrame />
        </div>
      </ViewErrorBoundary>
    );
  }

  if (activeView === "servers") {
    return (
      <ViewErrorBoundary viewName="Servidores">
        <div className="flex min-h-0 flex-1 flex-col">
          <DControlFrame
            onOpenSettings={() => {
              // El conector vive en Cerebro → Conexiones.
              setBrainTab("connectors");
              handleSelectView("kernel");
            }}
          />
        </div>
      </ViewErrorBoundary>
    );
  }

  if (activeView === "projects") {
    return (
      <ViewErrorBoundary viewName="Proyectos">
        <div className="flex min-h-0 flex-1 flex-col">
          <ProjectsPanel
            idleAction={
              <VoiceEyesButton
                voiceMode={surface.voiceMode}
                onToggleVoice={surface.handleVoiceToggle}
                onStopSpeaking={surface.handleInterruptSpeech}
                bubbleState={presentation.bubbleState}
                bubbleAmplitude={presentation.activeAmplitude}
              />
            }
            // "local": el que tenga cargado llama-server; el id del catálogo no cambia con él.
            model={models.modelMode === "cloud" ? models.selectedCloudModelId : "local"}
            describeModel={(modelId) => {
              const option = models.chatModels.find((candidate) => candidate.id === modelId);
              const cloud = option?.provider === "cloud";
              return { label: option && cloud ? option.label : servedLocalModel(modelId).name, cloud };
            }}
            modelLabel={(() => {
              const option = models.chatModels.find(
                (candidate) => candidate.id === (models.modelMode === "cloud" ? models.selectedCloudModelId : models.selectedLocalModelId),
              );
              // En Proyectos contesta el que charla, no el que programa.
              return option?.chatLabel ?? option?.label;
            })()}
            modelSelect={
              <ModelSelect
                models={models.chatModels}
                selectedId={chat.model}
                onSelect={models.handleSelectModel}
                selectedLocalId={models.selectedLocalModelId}
                selectedCloudId={models.selectedCloudModelId}
                onSelectLocal={models.handleSelectLocalModel}
                onSelectCloud={models.handleSelectCloudModel}
                mode={models.modelMode}
                onModeChange={models.handleModeChange}
                remoteReady={models.canUseRemoteModels}
                cloudStatusText={models.cloudStatusText}
                onManageModels={() => {
                  setBrainTab("models");
                  handleSelectView("kernel");
                }}
              />
            }
          />
        </div>
      </ViewErrorBoundary>
    );
  }

  if (activeView === "harband") {
    return (
      <ViewErrorBoundary viewName="Harband">
        <Suspense fallback={<LazyPanelFallback />}>
          <HarbandSoonView status={harband} onBack={() => setActiveView("chat")} />
        </Suspense>
      </ViewErrorBoundary>
    );
  }

  if (activeView === "radar") {
    return (
      <ViewErrorBoundary viewName="Radar">
        <div className="flex-1 overflow-y-auto px-4 pb-5 pt-3 sm:px-6 lg:px-8">
          <Suspense fallback={<LazyPanelFallback />}>
            <RadarPanel bubble={sphereButton(44)} sweepSound={settings.radarSweepSound} />
          </Suspense>
        </div>
      </ViewErrorBoundary>
    );
  }

  if (activeView === "house") {
    return (
      <ViewErrorBoundary viewName="House">
        <div className="flex-1 overflow-y-auto px-4 pb-5 pt-3 sm:px-6 lg:px-8">
          <Suspense fallback={<LazyPanelFallback />}>
            <HousePanel />
          </Suspense>
        </div>
      </ViewErrorBoundary>
    );
  }

  if (activeView === "bots") {
    return (
      <ViewErrorBoundary viewName="Bots">
        <BotChatView
          bots={bots}
          voice={{
            voiceMode: surface.voiceMode,
            onToggleVoice: surface.handleVoiceToggle,
            stopVoice: surface.stopVoice,
            isDictating: surface.dictationMode,
            onDictate: surface.handleDictate,
            setVoiceTarget: surface.setVoiceTarget,
            bubbleState: presentation.bubbleState,
            bubbleAmplitude: presentation.activeAmplitude,
          }}
        />
      </ViewErrorBoundary>
    );
  }

  if (activeView === "automations") {
    return (
      <ViewErrorBoundary viewName="Automations">
        <div className="flex-1 overflow-y-auto px-4 pb-5 pt-3 sm:px-6 lg:px-8">
          <Suspense fallback={<LazyPanelFallback />}>
            <AutomationsPanel api={automationsApi} />
          </Suspense>
        </div>
      </ViewErrorBoundary>
    );
  }

  if (activeView === "customize") {
    return (
      <ViewErrorBoundary viewName="Customize">
        <div className="flex-1 overflow-y-auto px-4 pb-5 pt-3 sm:px-6 lg:px-8">
          <Suspense fallback={<LazyPanelFallback />}>
            <CustomizePanel />
          </Suspense>
        </div>
      </ViewErrorBoundary>
    );
  }

  if (activeView === "editor") {
    // Como en la lista, un rechazo del host (p. ej. borrar con una corrida activa) se avisa.
    const report = (action: Promise<unknown>) => {
      action.catch((cause: unknown) => notify(messageOf(cause), "error"));
    };
    const showSession = (id: string) => openSession(agentKernel, onEditorWorkspaceChange, id);
    // Lo que se puede hacer con una sesión desde el ⋮ de la barra de su chat: lo
    // mismo que el "…" de la lista, con el grupo agrupado como en la lista.
    const actionsFor = (session: AgentSessionSummary | null): ChatSessionActions | undefined => {
      if (!session) return undefined;
      const repo = groupSessionsByRepo(agentKernel.sessions, { installRoot, mainRepoName: "daimon", editorWorkspace }).find(
        (candidate) => candidate.sessions.some((item) => item.id === session.id),
      );
      // En Argos la lista sigue el orden de las pestañas: moverla no se vería.
      const inArgos = isArgosTab(argos, session.id);
      const group = inArgos ? [session] : moveGroup(agentKernel.sessions, repo?.sessions ?? [session], session);
      return {
        argos: { active: inArgos, toggle: () => toggleArgos(session.id, showSession) },
        onRename: (title) => report(agentKernel.renameSession(session.id, title)),
        onSetFlags: (flags) => report(agentKernel.setSessionFlags(session.id, flags)),
        onDelete: () =>
          report(
            agentKernel.deleteSession(session.id).then(() => {
              // Si estaba en una columna de al lado, se cierra sin esperar al sondeo.
              if (agentKernel.sideSessionIds.includes(session.id)) agentKernel.closeSplit(session.id);
            }),
          ),
        onMove: (step) => {
          const patches = movePatches(group, session.id, step);
          report(Promise.all(patches.map((patch) => agentKernel.setSessionFlags(patch.id, { order: patch.order }))));
        },
        canMoveUp: canMove(group, session.id, -1),
        canMoveDown: canMove(group, session.id, 1),
        ...openerActions(session, desktopOpeners, installRoot, (message) => notify(message, "error")),
      };
    };
    const activeSession = agentKernel.sessions.find((session) => session.id === agentKernel.activeSessionId) ?? null;
    // Las de al lado que existen, en orden (varias, como Claude).
    const sideSessions = agentKernel.sideSessionIds
      .map((id) => agentKernel.sessions.find((session) => session.id === id))
      .filter((session): session is AgentSessionSummary => session !== undefined);
    const firstSide = sideSessions[0];
    // Lo que comparten todas las columnas.
    const shared: SharedEditorProps = {
      theme: editorTheme,
      models: models.chatModels,
      modelId: models.activeModelId,
      onSelectModel: models.handleSelectModel,
      selectedLocalModelId: models.selectedLocalModelId,
      selectedCloudModelId: models.selectedCloudModelId,
      onSelectLocalModel: models.handleSelectLocalModel,
      onSelectCloudModel: models.handleSelectCloudModel,
      modelMode: models.modelMode,
      onModeChange: models.handleModeChange,
      remoteReady: models.canUseRemoteModels,
      cloudStatusText: models.cloudStatusText,
      onManageModels: () => {
        setBrainTab("models");
        handleSelectView("kernel");
      },
      onDictate: surface.handleDictate,
      isDictating: surface.dictationMode,
      onConnect,
      runs: agentKernel.runs,
      onNewSession: () => void agentKernel.newSession(editorWorkspace),
      onOpenRemote: () => {
        // La conexión remota vive en Cerebro → Conexiones (BrainViews).
        setBrainTab("connectors");
        handleSelectView("kernel");
      },
    };
    const followsAnswer = Boolean(
      agentKernel.activeSessionId && agentKernel.runs.some((run) => run.sessionId === agentKernel.activeSessionId),
    );
    const primary = (onPanelOpenChange: (open: boolean) => void) => (
      <EditorPanel
        {...shared}
        onStartTeam={(text, workspace, attachmentIds, choice) =>
          agentKernel
            // El modo (Auto/Manual/Plan/Consulta) es el elegido en el prompt del editor; una pregunta sale como Consulta.
            // Con una respuesta antes en la sesión, «dale» acepta lo que propuso y sale como cambio.
            .startCodingTeam(text, workspace, attachmentIds, choice, runModeFor(text, readRunMode(), followsAnswer), {
              sessionId: agentKernel.activeSessionId,
              accepts: acceptsPrevious(text, followsAnswer),
            })
            .then(() => undefined)
        }
        onAgentCommand={agentKernel.runCommand}
        activeRun={agentKernel.activeRun}
        earlierRuns={earlierRunsOf(agentKernel.runs, agentKernel.activeSessionId, agentKernel.activeRun?.id)}
        draftWorkspace={agentKernel.activeSessionId ? null : agentKernel.draftWorkspace}
        pendingApprovals={agentKernel.pendingApprovals}
        runNotice={agentKernel.runNotice}
        artifacts={agentKernel.artifacts}
        runTasks={agentKernel.runTasks}
        onDiffReviewed={agentKernel.markDiffReviewed}
        reviewedChecksum={agentKernel.reviewedChecksumFor(agentKernel.activeRun?.id ?? null)}
        onWorkspaceChange={onEditorWorkspaceChange}
        activeSessionId={agentKernel.activeSessionId}
        sessionTitle={activeSession?.title ?? null}
        activeSession={activeSession}
        sessionActions={actionsFor(activeSession)}
        // Bifurcar: el borrador nuevo nace en la carpeta de la sesión de la que sale.
        onForkAnswer={(seed) => agentKernel.forkFrom(activeSession?.workspace ?? editorWorkspace, seed)}
        forkSeed={agentKernel.activeSessionId ? null : agentKernel.forkSeed}
        forkOrigin={agentKernel.activeForkOrigin}
        takesTerminalRequests
        onClearFork={agentKernel.clearFork}
        // Cerrar la primera deja a la de al lado como la sesión activa.
        onClose={firstSide ? () => agentKernel.selectSession(firstSide.id) : undefined}
        argosDaimon={
          argos.on
            ? {
                out: surface.screenShareMode,
                streaming: chat.isThinking ? (chat.streamingReply ?? "") : "",
                onSend: conversation.handleSendMessage,
                onToggleOut: onToggleCompanion,
                asking: sessionsAsking(agentKernel.sessions, agentKernel.runs, agentKernel.activeSessionId),
                onGo: showSession,
              }
            : null
        }
        argosColor={argos.on ? argosColorOf(argos, agentKernel.activeSessionId) : null}
        browserAllowed={browserOwner === null || browserOwner === PRIMARY}
        onClaimBrowser={() => setBrowserOwner(PRIMARY)}
        onPanelOpenChange={onPanelOpenChange}
        switcher={{ sessions: agentKernel.sessions, onPick: agentKernel.selectSession }}
      />
    );
    const columns: SessionColumn[] = [
      // La primera queda siempre con la misma clave: si abrir o cerrar columnas la cambiara de
      // lugar, React la desmontaría y se perderían su terminal, su Navegador y lo que tenía abierto.
      { id: PRIMARY, render: primary },
      ...sideSessions.map((session) => ({
        id: session.id,
        render: (onPanelOpenChange: (open: boolean) => void) => (
          <SideSessionColumn
            session={session}
            agentKernel={agentKernel}
            shared={shared}
            actions={actionsFor(session)}
            onPanelOpenChange={onPanelOpenChange}
            browserAllowed={browserOwner === null || browserOwner === session.id}
            onClaimBrowser={() => setBrowserOwner(session.id)}
          />
        ),
      })),
    ];
    return (
      <ViewErrorBoundary viewName="Editor">
        {argos.on && (
          <ArgosTabs
            sessions={agentKernel.sessions}
            activeId={agentKernel.activeSessionId}
            busy={agentKernel.busy}
            runs={agentKernel.runs}
            installRoot={installRoot}
            onSelect={showSession}
            onRename={(id, title) => report(agentKernel.renameSession(id, title))}
          />
        )}
        <SessionColumns columns={columns} onDropSession={(id) => agentKernel.openSplit(id)} />
      </ViewErrorBoundary>
    );
  }

  if (activeView === "kernel") {
    return (
      <ViewErrorBoundary viewName="Cerebro">
        {/* Sin ancho máximo ni padding propio: cada panel del Cerebro decide
            los suyos. misMEM necesita que sus divisorias lleguen al borde, y
            un padding acá se lo comería. */}
        <div className="flex flex-1 flex-col overflow-y-auto">
          <div className="flex w-full flex-1 flex-col min-h-0">
            <Suspense fallback={<LazyPanelFallback />}>
              <BrainViews
                settings={settings}
                setSettings={setSettings}
                health={health}
                harband={harband}
                host={host}
                models={models}
                voice={voice}
                connectorFocus={connectorFocus}
              />
            </Suspense>
          </div>
        </div>
      </ViewErrorBoundary>
    );
  }

  if (activeView === "router") {
    return (
      <ViewErrorBoundary viewName="Router">
        <div className="flex-1 overflow-y-auto px-4 pb-5 pt-2 sm:px-6 lg:px-8 flex flex-col min-h-0">
          <div className="mx-auto w-full max-w-5xl flex-1 flex flex-col min-h-0">
            <Suspense fallback={<LazyPanelFallback />}>
              <RouterPanel />
            </Suspense>
          </div>
        </div>
      </ViewErrorBoundary>
    );
  }

  const { isSpeaking, bubbleState, visibleChatPhase, visibleChatPhaseLabel, activeAmplitude } = presentation;
  const externalShareActive = surface.screenShareMode && hasSystemShareScreen();
  return (
    <div className="daimon-chat-shell relative mx-auto flex flex-1 min-h-0 w-full max-w-3xl flex-col">
      <WebCompanion
        settings={settings}
        setSettings={setSettings}
        editorTheme={editorTheme}
        surface={surface}
        inbox={inbox}
        presentation={presentation}
        onOpenShareChat={onOpenShareChat}
        inChat
      />
      <ChatPanel
        history={chat.history}
        streamingReply={visibleStreamingReply}
        liveStats={chat.liveStats}
        model={chat.model}
        models={models.chatModels}
        modelMode={models.modelMode}
        onModeChange={models.handleModeChange}
        remoteReady={models.canUseRemoteModels}
        cloudStatusText={models.cloudStatusText}
        onManageModels={() => {
          setBrainTab("models");
          handleSelectView("kernel");
        }}
        onSelectModel={models.handleSelectModel}
        selectedLocalModelId={models.selectedLocalModelId}
        selectedCloudModelId={models.selectedCloudModelId}
        onSelectLocalModel={models.handleSelectLocalModel}
        onSelectCloudModel={models.handleSelectCloudModel}
        endpoint={chat.baseUrl.replace(/^https?:\/\//, "")}
        voiceMode={surface.voiceMode}
        isThinking={chat.isThinking}
        isSpeaking={isSpeaking}
        phase={visibleChatPhase}
        phaseLabel={visibleChatPhaseLabel}
        turnStartedAt={chat.startedAt}
        bubbleState={bubbleState}
        bubbleAmplitude={activeAmplitude}
        hideVoiceScreen={externalShareActive}
        transcript={voice.transcript}
        chatError={chat.error}
        voiceError={voice.voiceError}
        onSend={conversation.handleSendMessage}
        onPanelMessage={(role, text) =>
          role === "user" ? chat.appendUserMessage(text) : chat.appendAssistantMessage(text)
        }
        threadEpoch={conversation.threadEpoch}
        work={workMode}
        handsOn={settings.companionHands === true}
        onAbort={surface.handleInterruptSpeech}
        onRetry={conversation.handleRetryLastTurn}
        onRate={conversation.handleRateMessage}
        onEditMessage={conversation.handleEditMessage}
        onToggleVoice={surface.handleVoiceToggle}
        onCancelSpeech={surface.voiceMode ? surface.handleInterruptSpeech : voice.cancelSpeech}
        onStopSpeaking={surface.handleInterruptSpeech}
        camera={{ active: surface.camera.active, onToggle: () => void surface.camera.toggle() }}
        onDictate={surface.handleDictate}
        isDictating={surface.dictationMode}
        pendingTasks={inbox.pendingTasks}
        onAcceptTask={inbox.handleAcceptTask}
      />
    </div>
  );
}

/**
 * Las vistas: cada una dibuja lo suyo. El acompañante de la web va aparte porque se prende
 * desde cualquier vista; antes vivía sólo en el chat y, prendido desde Bots o Proyectos, el
 * botón quedaba activo sin que se viera nada.
 */
export function ShellViews(props: ShellViewsProps) {
  return (
    <>
      <ActiveView {...props} />
      {props.activeView !== "chat" && (
        <WebCompanion
          settings={props.settings}
          setSettings={props.setSettings}
          editorTheme={props.editorTheme}
          surface={props.surface}
          inbox={props.inbox}
          presentation={props.presentation}
          onOpenShareChat={props.onOpenShareChat}
          inChat={false}
        />
      )}
    </>
  );
}

type WebCompanionProps = Pick<
  ShellViewsProps,
  "settings" | "setSettings" | "editorTheme" | "surface" | "inbox" | "presentation" | "onOpenShareChat"
> & {
  /** En el chat también lleva los avisos proactivos; fuera de él, sólo la pantallita prendida. */
  inChat: boolean;
};

function WebCompanion({
  settings,
  setSettings,
  editorTheme,
  surface,
  inbox,
  presentation,
  onOpenShareChat,
  inChat,
}: WebCompanionProps) {
  const { bubbleState, visibleChatPhase, visibleChatPhaseLabel, activeAmplitude } = presentation;
  const systemScreen = hasSystemShareScreen();
  const externalShareActive = surface.screenShareMode && systemScreen;
  // Con la campanita de arriba a la vista, los avisos van ahí (16/12): acá no se repiten.
  const hayCampana = useHayCampana();
  // En modo voz el chat monta su propio VoiceOverlay (ver ChatPanel.tsx), acotado a los mensajes.
  if (surface.voiceMode) return null;
  const bubbleMode: BubbleMode = surface.screenShareMode && !systemScreen ? "screen-share" : "chat";
  if (!inChat && bubbleMode !== "screen-share") return null;
  return (
    <BubbleCompanion
      state={bubbleState}
      amplitude={activeAmplitude}
      mode={bubbleMode}
      phase={visibleChatPhase}
      phaseLabel={visibleChatPhaseLabel}
      dockedCorner={settings.bubbleDockedCorner}
      onAnchorCorner={(corner) => setSettings((s) => ({ ...s, bubbleDockedCorner: corner }))}
      onCaptureScreen={surface.handleCaptureScreen}
      onToggleRealtimeShare={() => void surface.toggleRealtimeScreen()}
      onCloseDock={surface.handleCloseDaimonSurface}
      realtimeActive={surface.realtimeActive}
      uiTheme={surfaceTheme(editorTheme)}
      onToggleUiTheme={() =>
        setSettings((st) => ({
          ...st,
          editorTheme: toggledSurfaceTheme(editorTheme),
        }))
      }
      onOpenShareChat={onOpenShareChat}
      proactiveNotifications={!inChat || externalShareActive || hayCampana ? [] : inbox.proactiveNotifications}
      onDismissProactive={inbox.handleDismissProactive}
      onOpenProactive={inbox.handleOpenProactive}
      onActProactive={(id) => void inbox.handleActProactive(id)}
    />
  );
}

/** En la app de escritorio la pantallita es una ventana del sistema: dibujarla también en la página la duplicaba. */
function hasSystemShareScreen(): boolean {
  return Boolean((window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
}
