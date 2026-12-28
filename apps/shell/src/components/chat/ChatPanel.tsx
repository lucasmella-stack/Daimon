import type { DictationLive } from "../../hooks/useVoiceTypes";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import type { BubbleState } from "@daimon/core";

import { VoiceOverlay } from "../BubbleCompanion";
import { useDraft } from "../../hooks/useDraft";
import type { ChatMessage, ChatTurnPhase, LiveStreamStats } from '../../hooks/useChat';
import { getMessageText } from "../../hooks/useChat";
import type { RateResult } from "../../hooks/useConversationLifecycle";
import type { ChatModelOption } from "../../app/models";
import type { PendingTask } from "../../app/settingsTypes";
import type { ChatRoutingMode } from "../../app/chat/payload";
import { ModelSelect } from "../editor/ModelSelect";
import { activeProgram, useInstalledPrograms, useProgramSelection } from "../../app/programChoice";
import { WorkModelSelect } from "./WorkModelSelect";
import { ThinkingIndicator } from "./ThinkingIndicator.js";
import { ArtifactCanvas, extractArtifacts, type ArtifactData } from "./ArtifactCanvas.js";
import { buildBlankCanvasArtifact } from "./blankCanvas";
import { isFromPrivateReply } from "../../app/chat/messages";
import { routeMessageToAgent } from "./agentDispatch";
import { modelRefFor } from "../../app/agentModels";
import { useProviderConnections } from "../../hooks/useProviderConnections";
import { isPanelKind, newPanelGoal, PANEL_PLACEHOLDER, type PanelGoal, type PanelKind } from "./panelGoal";
import { BrowserPanel } from "./BrowserPanel";
import { CanvasSplitView } from "./CanvasSplitView";
import { ChatComposer, type ComposerMode } from "./ChatComposer";
import { RunTranscript } from "../editor/RunTranscript";
import { RunView } from "../editor/RunView";
import { RunTasksPane, useRunTasks } from "../editor/RunBanner";
import { EarlierRuns } from "../editor/EarlierRuns";
import { WorkPermissionCard } from "./WorkPermissionCard";

import type { AgentRunSummary } from "@daimon/core";
import type { AgentInputCommand } from "../../app/agentCommands";
import type { PendingApproval, RunArtifact, RunTaskDetail } from "../../hooks/useAgentKernel";
import { detectWorkIntent, type WorkIntent } from "../../app/workIntent";
import { asksToSearchTheWeb } from "../../app/screenAction";
import { asksToConnectProvider } from "../../app/providerConnect";
import { CodeAgentPanel } from "./CodeAgentPanel";
import { capturePhoto } from "../../app/nativeCamera";
import { logger } from "../../app/logger";
import { photoSrc, readImageFile, type PhotoAttachment } from "../../app/photoAttachment";
import { MarkupEditor } from "../markup/MarkupEditor";
import { ComputerPanel } from "./ComputerPanel";
import { CreationMenu } from "./CreationMenu";
import { MessageList } from "./MessageList";
import { PendingTasksStrip } from "./ChatPanelPieces";
import { isFinished } from "../../app/runStatus";
import { useMessageQueue, type QueuedMessage } from "../../hooks/useMessageQueue";
import { messageOf } from "../../app/errorText";

/** Las corridas que ya no van a hacer nada más. */

interface ChatPanelProps {
  history: ChatMessage[];
  streamingReply: string;
  liveStats?: LiveStreamStats | null;
  model: string;
  models: ChatModelOption[];
  onSelectModel: (id: string) => void;
  selectedLocalModelId?: string;
  selectedCloudModelId?: string;
  onSelectLocalModel?: (id: string) => void;
  onSelectCloudModel?: (id: string) => void;
  modelMode: ChatRoutingMode;
  onModeChange: (mode: ChatRoutingMode) => void;
  remoteReady?: boolean;
  /** Lo que se le pide a un panel y lo que contesta, para que quede en la charla. */
  onPanelMessage?: (role: "user" | "assistant", text: string) => void;
  cloudStatusText?: string;
  onManageModels?: () => void;
  endpoint: string;
  voiceMode: boolean;
  isThinking: boolean;
  isSpeaking: boolean;
  phase: ChatTurnPhase;
  phaseLabel: string;
  turnStartedAt: number | null;
  bubbleState: BubbleState;
  bubbleAmplitude: number;
  /** Avoid rendering a second in-app bubble while the OS share screen is active. */
  hideVoiceScreen?: boolean;
  transcript: string;
  chatError: string | null;
  voiceError: string | null;
  /** La conversación en pantalla: cuando cambia, la cola no sigue en la nueva. */
  threadEpoch?: number;
  /** La foto adjunta en el input, si hay, va con el mensaje. */
  onSend: (message: string, photo?: PhotoAttachment) => Promise<string>;
  /** Vaciar el chat. Hoy el panel NO lo consume: la acción vive en el sidebar
   * ("Nuevo chat"). Se mantiene en la interfaz porque ShellViews lo sigue
   * pasando; si nadie lo va a cablear acá, conviene borrarlo de ambos lados. */
  onAbort?: () => void;
  /** Re-run the last user turn (shown when idle after a reply/stop). */
  onRetry?: () => void;
  /** 👍 de una respuesta: el intercambio se guarda en misMEM. */
  onRate?: (index: number, content: string) => Promise<RateResult>;
  /** Edit the user message at `index` and re-run the turn from there. */
  onEditMessage?: (index: number, newText: string) => void;
  onToggleVoice: () => void;
  onCancelSpeech: () => void;
  onStopSpeaking?: () => void;
  /** La cámara de la voz avanzada. */
  camera?: { active: boolean; onToggle: () => void };
  onDictate: (onText: (text: string) => void, live: DictationLive) => void;
  isDictating: boolean;
  pendingTasks?: PendingTask[];
  onAcceptTask?: (taskId: string) => void;
  /** Work mode: the message becomes a coding-team job over a folder of this computer. */
  work?: WorkMode;
  /** «Que use el mouse y el teclado» en Ajustes: buscar en internet se hace en la compu de verdad. */
  handsOn?: boolean;
}

export interface WorkPermissionRequest {
  objective: string;
  folder: string;
  /** La foto que iba con el pedido, ya subida: se manda igual al dar el permiso. */
  attachmentIds?: string[];
}

export interface WorkMode {
  mode: ComposerMode;
  /** Ya no se usa: el modo sale de si hay carpeta adjunta (un solo chat, 20/12). */
  onModeChange?: (mode: ComposerMode) => void;
  folder: string | null;
  /** "picked" (a folder of the disk) or "editor" (the project open in the code editor, via "Omitir"). */
  folderSource?: "picked" | "editor" | null;
  /** Una carpeta personal (Descargas, fotos…): ahí se busca lo que se pide, nunca se cambia nada. */
  folderIsPersonal?: boolean;
  /** El pedido fue a la carpeta que nombró («en descargas») y no a la elegida: se avisa en una línea. */
  folderNotice?: string | null;
  onPickFolder: () => void;
  /** "Omitir": work on the project open in the editor instead of picking a folder. */
  onSkipFolder?: () => void;
  onClearFolder?: () => void;
  /** `intent`: consulta (leer y contestar) o cambio; lo detecta Daimon y la persona lo puede corregir. */
  /** `photo`: la foto de la caja, que el agente recibe descrita (16/12). */
  onStartWork: (objective: string, folder: string, intent: WorkIntent, photo?: PhotoAttachment) => Promise<void>;
  /** La corrección de la persona al chip para el pedido en curso, o null si vale lo detectado. */
  intentOverride: WorkIntent | null;
  onIntentOverride: (intent: WorkIntent | null) => void;
  activeRun: AgentRunSummary | null;
  /** Los pedidos anteriores del hilo de Work de este chat, arriba del activo. */
  earlierRuns?: readonly AgentRunSummary[];
  /** El pedido que espera permiso para cambiar archivos: se pregunta al mandarlo. */
  permissionRequest?: WorkPermissionRequest | null;
  onAnswerPermission?: (answer: "once" | "always" | "no") => Promise<void>;
  /** La carpeta con «permitir siempre» dado mientras la app esté abierta, o null. */
  allowedFolder?: string | null;
  onRevokeFolder?: () => void;
  phaseLabel: string;
  pendingApprovals: PendingApproval[];
  artifacts: RunArtifact[];
  /** Lo que escribió cada agente: en una consulta, la respuesta. */
  runTasks: RunTaskDetail[];
  /** La foto que iba con cada pedido, por id de corrida (se dibuja arriba de su globo). */
  runPhotos?: Readonly<Record<string, string>>;
  onRunCommand: (command: AgentInputCommand) => Promise<string>;
}

export function ChatPanel({
  history,
  streamingReply,
  liveStats,
  model,
  models,
  onSelectModel,
  selectedLocalModelId,
  selectedCloudModelId,
  onSelectLocalModel,
  onSelectCloudModel,
  modelMode,
  onModeChange,
  remoteReady,
  onPanelMessage,
  cloudStatusText,
  onManageModels,
  voiceMode,
  isThinking,
  isSpeaking,
  phase,
  phaseLabel,
  turnStartedAt,
  bubbleState,
  bubbleAmplitude,
  hideVoiceScreen = false,
  transcript,
  chatError,
  voiceError,
  onSend,
  threadEpoch = 0,
  onRetry,
  onRate,
  onEditMessage,
  onAbort,
  onToggleVoice,
  onCancelSpeech,
  onStopSpeaking,
  camera,
  onDictate,
  isDictating,
  pendingTasks = [],
  onAcceptTask,
  work,
  handsOn = false,
}: ChatPanelProps) {
  const [draft, setDraft] = useDraft("composer");
  // La foto espera en el input hasta que se manda el mensaje (28/10).
  const [photo, setPhoto] = useState<PhotoAttachment | null>(null);
  const [markingPhoto, setMarkingPhoto] = useState(false);
  const attachPhoto = (next: PhotoAttachment | null) => {
    if (next) setPhoto(next);
  };
  // Claude Code y Gemini con la suscripción, también en el chat (20/12): la elección se comparte con el Editor.
  const programs = useInstalledPrograms();
  const [programSelected, selectProgram] = useProgramSelection();
  const program = activeProgram(programSelected, programs);
  // El navegador lo maneja el modelo elegido, nunca «la nube activa» en su lugar.
  const connections = useProviderConnections();
  const browserModel = modelRefFor({
    mode: modelMode,
    canUseRemoteModels: remoteReady ?? false,
    cloudModelId: selectedCloudModelId,
    connections,
  }).modelRef;
  const modelSelectProps: ComponentProps<typeof ModelSelect> = {
    programs,
    selectedProgram: program,
    onSelectProgram: selectProgram,
    models,
    selectedId: model,
    onSelect: onSelectModel,
    selectedLocalId: selectedLocalModelId,
    selectedCloudId: selectedCloudModelId,
    onSelectLocal: onSelectLocalModel,
    onSelectCloud: onSelectCloudModel,
    mode: modelMode,
    onModeChange,
    remoteReady,
    cloudStatusText,
    onManageModels,
  };
  const [activeArtifact, setActiveArtifact] = useState<ArtifactData | null>(null);
  const [canvasExpanded, setCanvasExpanded] = useState(false);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [computerOpen, setComputerOpen] = useState(false);
  const [codeAgentOpen, setCodeAgentOpen] = useState(false);
  // Las tareas de la corrida de Work abiertas en una columna al costado (botón de expandir del recuadro).
  const [tasksPaneWanted, setTasksPaneWanted] = useState(false);
  const [agentGoal, setAgentGoal] = useState<PanelGoal | undefined>(undefined);
  // Con un panel abierto, el input del chat le escribe a ese panel.
  const openPanel: PanelKind | null = browserOpen ? 'browser' : computerOpen ? 'computer' : codeAgentOpen ? 'code' : null;
  const lastOpenedArtifactRef = useRef<string | null>(null);

  const liveTranscript = transcript.trim();

  useEffect(() => {
    const latestAssistant = [...history].reverse().find((message) => message.role === "assistant");
    if (!latestAssistant) return;
    const textContent = getMessageText(latestAssistant.content);
    const [artifact] = extractArtifacts(textContent);
    if (!artifact || artifact.id === lastOpenedArtifactRef.current) return;
    lastOpenedArtifactRef.current = artifact.id;
    setActiveArtifact(artifact);
  }, [history]);

  const [workError, setWorkError] = useState<string | null>(null);
  // Una línea de aviso en Work que no es un error (p. ej. «esto lo hace la Charla»).
  const [workNotice, setWorkNotice] = useState<string | null>(null);
  // En Work, lo que Daimon detectó del pedido (o lo que la persona eligió en el chip).
  // En una carpeta personal siempre es consulta: ahí no se cambia nada.
  const workIntent: WorkIntent = work?.folderIsPersonal ? "ask" : (work?.intentOverride ?? detectWorkIntent(draft));
  // Lo que se manda en el momento o, si estaba ocupado, cuando sale de la cola. Si falla, el texto
  // vuelve a la caja, arriba de lo que ya haya escrito ahí: ni se pierde uno ni se pisa el otro.
  const restoreDraft = (text: string) => setDraft((current) => (current.trim() && text ? `${text}\n${current}` : text || current));
  const deliverText = async (trimmed: string, mode: "chat" | "work", sentPhoto?: PhotoAttachment) => {
    if (mode === "work" && work && asksToConnectProvider(trimmed)) {
      // Conectar una API lo hace la Charla (`conectar_proveedor` del host): en Work el agente que
      // sólo lee no puede, y la clave fuera de la carpeta no la alcanza (16/12, «derrapó todo»).
      setWorkError(null);
      setWorkNotice("Conectar una API lo hace la Charla: te lo mandé por ahí.");
      try {
        await (sentPhoto ? onSend(trimmed, sentPhoto) : onSend(trimmed));
      } catch (error) {
        setWorkNotice(null);
        restoreDraft(trimmed);
        if (sentPhoto) setPhoto((current) => current ?? sentPhoto);
        setWorkError(messageOf(error));
      }
      return;
    }
    if (mode === "work" && work) {
      // Work mode never goes to the chat model: it is a job for the coding team.
      setWorkNotice(null);
      if (!work.folder) {
        restoreDraft(trimmed);
        if (sentPhoto) setPhoto((current) => current ?? sentPhoto);
        setWorkError("Elegí primero una carpeta para trabajar.");
        return;
      }
      try {
        setWorkError(null);
        const intent = work.intentOverride ?? detectWorkIntent(trimmed);
        await (sentPhoto
          ? work.onStartWork(trimmed, work.folder, intent, sentPhoto)
          : work.onStartWork(trimmed, work.folder, intent));
      } catch (error) {
        restoreDraft(trimmed);
        if (sentPhoto) setPhoto((current) => current ?? sentPhoto);
        setWorkError(messageOf(error));
      }
      return;
    }
    if (sentPhoto) {
      // Una foto en Chat es una pregunta sobre la imagen: no se busca panel.
      try {
        await onSend(trimmed, sentPhoto);
      } catch {
        restoreDraft(trimmed);
        setPhoto((current) => current ?? sentPhoto);
      }
      return;
    }
    // Con las manos prendidas, la búsqueda va a tu navegador (el panel de la compu), como con Alt+Z.
    if (handsOn && asksToSearchTheWeb(trimmed)) {
      onPanelMessage?.("user", trimmed);
      setAgentGoal(newPanelGoal(trimmed, "computer"));
      setBrowserOpen(false);
      setComputerOpen(true);
      setCodeAgentOpen(false);
      return;
    }
    try {
      const route = await routeMessageToAgent(trimmed);
      // Sólo los tres paneles; otro intent sigue como mensaje de chat (antes
      // cerraba todo y el mensaje no iba a ningún lado).
      // Con Claude o Gemini elegidos, buscar en la web lo hacen ellos en el chat: el navegador de
      // Daimon no puede usar una suscripción paso a paso, y otro modelo en su lugar no se elige solo.
      // «Abrí YouTube» sí va al navegador: Claude no puede abrir páginas en Daimon.
      const ownSearch = program !== null && route?.intent === "browser" && asksToSearchTheWeb(trimmed);
      if (route && isPanelKind(route.intent) && !ownSearch) {
        // Lo que se le pide al navegador queda en la charla, con su respuesta (20/12).
        if (route.intent !== "code") onPanelMessage?.("user", trimmed);
        setAgentGoal(newPanelGoal(route.goal, route.intent));
        setBrowserOpen(route.intent === "browser");
        setComputerOpen(route.intent === "computer");
        setCodeAgentOpen(route.intent === "code");
        return;
      }
      await onSend(trimmed);
    } catch {
      restoreDraft(trimmed); // restaurar para reintentar
    }
  };
  // Mientras piensa o trabaja, lo que se escribe espera su turno y sale solo
  //: antes, Enter cortaba la respuesta en curso, y en Work no había cómo mandarlo.
  const workBusy = (!!work?.activeRun && !isFinished(work.activeRun.status)) || !!work?.permissionRequest;
  const messageQueue = useMessageQueue(
    { chat: isThinking, work: workBusy },
    (message: QueuedMessage) => deliverText(message.text, message.mode, message.photo),
    // Otro chat: lo que esperaba no es para ese. Vuelve a la caja en vez de salir ahí (16/12).
    threadEpoch,
    (dropped) => {
      const text = dropped.map((message) => message.text).join("\n");
      if (text) restoreDraft(text);
      const droppedPhoto = dropped.find((message) => message.photo)?.photo;
      if (droppedPhoto) setPhoto((current) => current ?? droppedPhoto);
    },
  );
  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed && !photo) return;
    const mode = work?.mode === "work" ? "work" : "chat";
    // En Work, la foto va con el pedido como adjunto: el agente la recibe descrita (16/12). Antes
    // había que pasar a Chat para mandarla.
    const workPhoto = mode === "work" && photo ? photo : undefined;
    const workText = trimmed || (workPhoto ? "Mirá esta foto" : "");
    // Ocupado, o con otros esperando (para no adelantarse): a la cola, con su foto si la tiene (una
    // foto en Chat mientras pensaba cortaba la respuesta, 16/12). Un panel abierto recibe el texto ya.
    if (!openPanel && (messageQueue.queue.length > 0 || (mode === "work" ? workBusy : isThinking))) {
      setDraft("");
      setPhoto(null);
      messageQueue.enqueue(trimmed || (photo ? "Mirá esta foto" : ""), mode, photo ?? undefined);
      return;
    }
    if (workPhoto) {
      setDraft("");
      setPhoto(null);
      await deliverText(workText, "work", workPhoto);
      return;
    }
    if (photo) {
      // Con foto no se busca panel: es una pregunta sobre la imagen.
      const sent = photo;
      const text = trimmed || "Mirá esta foto";
      setDraft("");
      setPhoto(null);
      try {
        await onSend(text, sent);
      } catch {
        restoreDraft(trimmed);
        setPhoto((current) => current ?? sent);
      }
      return;
    }
    // Limpiar YA, antes de cualquier await: el ruteo + la respuesta (sobre todo en
    // nube) tardan segundos, y el texto quedaba "pegado" en el composer mientras el
    // mensaje ya figuraba enviado en el chat. Si algo revienta, se restaura abajo.
    setDraft("");
    if (openPanel) {
      if (openPanel !== "code") onPanelMessage?.("user", trimmed);
      setAgentGoal(newPanelGoal(trimmed, openPanel));
      return;
    }
    await deliverText(trimmed, mode);
  };

  // Voice mode needs the empty message region to keep its dock anchored above
  // the composer even before the first utterance arrives.
  // A Work run (or its error) is content too: the card sits above the input, not centered.
  // El permiso que espera también: con el chat vacío quedaba arriba de todo, lejos del cuadro (17/11).
  const hasWorkContent =
    work?.mode === "work" && (!!work.activeRun || !!workError || !!workNotice || !!work.permissionRequest);
  // Una tarea de Work en curso se corta desde el input, como una respuesta del chat.
  const runningWork =
    work?.mode === "work" && !!work.activeRun && !isFinished(work.activeRun.status) ? work : null;
  // Cómo va la corrida de Work: el badge en la fila de abajo del cuadro y, al tocarlo, las tareas arriba.
  const tasksPaneOpen = tasksPaneWanted && work?.mode === "work";
  const tasksPaneOnly = tasksPaneOpen && !openPanel;
  const tasksView = useRunTasks(work?.mode === "work" ? (work.activeRun ?? null) : null, {
    // Con otro panel ocupando el costado, las tareas van en el recuadro.
    onExpand: work?.mode === "work" && !openPanel ? () => setTasksPaneWanted(true) : undefined,
  });
  const hasMessages = voiceMode || history.length > 0 || !!streamingReply || isThinking || !!chatError || !!voiceError || hasWorkContent;

  // Lo de Work va en el scroll de la charla, debajo de los mensajes: afuera crecía sin tope y empujaba
  // el cuadro de texto fuera de la vista (Lucas, 8/12, «se fue toda la vista para abajo»).
  const workTail = work?.mode === "work" && (work.activeRun || workError || workNotice || work.permissionRequest) ? (
    <div className="mx-auto mt-3 flex w-full max-w-2xl flex-col items-stretch gap-2">
      {workError && <p className="text-xs text-red-500">{workError}</p>}
      {workNotice && <p className="text-xs text-ink-faint">{workNotice}</p>}
      {work.activeRun && (
        <>
          {/* Lo que pediste y lo que contestó cada agente, como en el Editor: en una
              consulta, la respuesta; antes sólo se veía el estado de cada tarea. */}
          <EarlierRuns runs={work.earlierRuns ?? []} bubble="chat" photos={work.runPhotos} />
          {work.folderNotice && <p className="text-xs text-ink-faint">{work.folderNotice}</p>}
          <RunTranscript
            objective={work.activeRun.objective}
            tasks={work.runTasks}
            bubble="chat"
            live={work.activeRun.status === "queued" || work.activeRun.status === "running"}
            photo={work.runPhotos?.[work.activeRun.id]}
          />
          {/* Con la corrida cambia todo: lo que dijo un comando de la anterior no queda pegado. */}
          <RunView
            key={work.activeRun.id}
            run={work.activeRun}
            pendingApprovals={work.pendingApprovals}
            artifacts={work.artifacts}
            onCommand={work.onRunCommand}
          />
        </>
      )}
      {work.permissionRequest && work.onAnswerPermission && (
        <WorkPermissionCard request={work.permissionRequest} onAnswer={work.onAnswerPermission} />
      )}
    </div>
  ) : null;

  const setDraftWithPrefix = (prefix: string) => {
    setDraft((current) => {
      const trimmed = current.trim();
      return trimmed ? `${prefix}${trimmed}` : prefix;
    });
  };

  const openBlankCanvas = () => {
    const artifact = buildBlankCanvasArtifact();
    lastOpenedArtifactRef.current = artifact.id;
    setActiveArtifact(artifact);
  };

  const composer = (
          <ChatComposer
            draft={draft}
            setDraft={setDraft}
            onSubmit={handleSubmit}
            photo={photo}
            onEditPhoto={() => setMarkingPhoto(true)}
            onRemovePhoto={() => setPhoto(null)}
            onPastePhoto={(file) => void readImageFile(file).then(attachPhoto)}
            placeholderOverride={openPanel ? PANEL_PLACEHOLDER[openPanel] : undefined}
            hasMessages={hasMessages}
            isThinking={isThinking || !!runningWork}
            queued={messageQueue.queue}
            onRemoveQueued={messageQueue.remove}
            onEditQueued={(id) => {
              const taken = messageQueue.take(id);
              if (!taken) return;
              setDraft((current) => (current.trim() ? `${current.trim()}\n${taken.text}` : taken.text));
              if (taken.photo) setPhoto((current) => current ?? taken.photo ?? null);
            }}
            onStop={runningWork ? () => void runningWork.onRunCommand({ name: "cancel", argument: "" }) : onAbort}
            stopLabel={runningWork ? "Detener" : undefined}
            isSpeaking={isSpeaking}
            isDictating={isDictating}
            voiceMode={voiceMode}
            onDictate={onDictate}
            onCancelSpeech={onCancelSpeech}
            onStopSpeaking={onStopSpeaking}
            onToggleVoice={onToggleVoice}
            bubbleState={bubbleState}
            bubbleAmplitude={bubbleAmplitude}
            hideVoiceScreen={hideVoiceScreen}
            mode={work?.mode}
            onModeChange={work?.onModeChange}
            workFolder={work?.folder ?? null}
            workFolderSource={work?.folderSource ?? null}
            onPickFolder={work?.onPickFolder}
            onSkipFolder={work?.onSkipFolder}
            onClearFolder={work?.onClearFolder}
            workIntent={work ? workIntent : undefined}
            onToggleWorkIntent={work ? () => work.onIntentOverride(workIntent === "ask" ? "change" : "ask") : undefined}
            // Con la columna abierta el botón no haría nada, como en el Editor.
            runBadge={tasksPaneOnly ? undefined : tasksView.badge}
            creationMenu={
              <CreationMenu
                {...(work ? { onAttachFolder: work.onPickFolder } : {})}
                onOpenCanvas={openBlankCanvas}
                onOpenBrowser={() => {
                  setBrowserOpen(true);
                  setComputerOpen(false);
                }}
                onOpenComputer={() => {
                  setComputerOpen(true);
                  setBrowserOpen(false);
                  setCodeAgentOpen(false);
                }}
                onOpenCodeAgent={() => {
                  setCodeAgentOpen(true);
                  setBrowserOpen(false);
                  setComputerOpen(false);
                }}
                onPrefixDraft={setDraftWithPrefix}
                onCapturePhoto={() =>
                  void capturePhoto().then(attachPhoto, (error: unknown) => logger.warn("No se pudo sacar la foto:", error))
                }
              />
            }
            modelSelect={
              // En Work el selector también ofrece el Equipo (Arquitecto → Peón).
              work?.mode === "work" ? (
                <WorkModelSelect {...modelSelectProps} />
              ) : (
                <ModelSelect {...modelSelectProps} />
              )
            }
          />
  );

  const chatContent = (
    <div className="flex flex-1 flex-col min-h-0">
      {/* Voice stays docked under the transcript; it never obscures messages.
          With nothing to show this region is not mounted at all: a `flex-1`
          box with no content pushed the composer to the bottom of the view,
          and its `my-auto` had no free space to center in. */}
      {hasMessages && (
      <div className="relative flex flex-1 flex-col min-h-0">
        {(
          <MessageList
            history={history}
            streamingReply={streamingReply}
            liveStats={liveStats}
            isThinking={isThinking}
            chatError={chatError}
            voiceError={voiceError}
            thinkingIndicator={
              <ThinkingIndicator
                phase={phase}
                phaseLabel={phaseLabel}
                startedAt={turnStartedAt}
              />
            }
            onOpenArtifact={setActiveArtifact}
            onRate={onRate}
            onEditMessage={onEditMessage}
            onRetry={onRetry}
            tail={workTail}
          />
        )}
        {voiceMode && (
          <VoiceOverlay
            state={bubbleState}
            amplitude={bubbleAmplitude}
            transcript={liveTranscript}
            onClick={onToggleVoice}
            camera={camera}
          />
        )}
      </div>
      )}
      <PendingTasksStrip pendingTasks={pendingTasks} onAcceptTask={onAcceptTask} />

      {/* Las tareas y cuánto lleva, arriba del cuadro cuando se abren desde el badge (Lucas, 1/12:
          cerrado va debajo, como en el Editor). */}
      {work?.mode === "work" && tasksView.box && (
        <div className="mx-auto mb-2 flex w-full max-w-2xl flex-col items-stretch">{tasksView.box}</div>
      )}

      {markingPhoto && photo && (
        <MarkupEditor
          src={photoSrc(photo)}
          onSave={(marked) => {
            setPhoto(marked);
            setMarkingPhoto(false);
          }}
          onClose={() => setMarkingPhoto(false)}
        />
      )}

      {/* Empty session: greeting + input high in the view, like a fresh page,
          instead of an input glued to the bottom under a blank area. The stage
          must WRAP the composer: an empty `flex-1` sibling just eats the space.
          Con mensajes el mismo envoltorio queda `contents` (sin caja): si el cuadro cambiara de padre,
          React lo desmontaría y el primer mensaje le sacaba el foco (16/12). */}
      <div
        data-testid={hasMessages ? undefined : "chat-empty-stage"}
        className={hasMessages ? "contents" : "flex flex-1 flex-col justify-center pb-[12vh]"}
      >
        {composer}
      </div>
    </div>
  );

  // Full-width chat unless a side panel (canvas, browser, computer or code agent) is open.
  if (!activeArtifact && !browserOpen && !computerOpen && !codeAgentOpen && !tasksPaneOpen) return chatContent;

  const sidePanel = browserOpen ? (
    <BrowserPanel
      goal={agentGoal}
      model={browserModel}
      onAnswer={(answer, drove) =>
        onPanelMessage?.(
          "assistant",
          // Con Claude o Gemini elegidos el navegador lo maneja otro modelo: se dice, nunca en silencio.
          program && drove ? `${answer}\n\n_El navegador lo manejó ${drove}: tu suscripción no lo puede manejar paso a paso._` : answer,
        )
      }
      onClose={() => {
        setBrowserOpen(false);
        setAgentGoal(undefined);
      }}
    />
  ) : computerOpen ? (
    <ComputerPanel
      goal={agentGoal}
      // Con Claude o Gemini elegidos no hay forma de que vean la pantalla: mira la vista configurada.
      model={program ? undefined : browserModel}
      onLine={onPanelMessage ? (_kind, text) => onPanelMessage("assistant", text) : undefined}
      onClose={() => {
        setComputerOpen(false);
        setAgentGoal(undefined);
      }}
    />
  ) : codeAgentOpen ? (
    <CodeAgentPanel
      goal={agentGoal}
      onClose={() => {
        setCodeAgentOpen(false);
        setAgentGoal(undefined);
      }}
    />
  ) : tasksPaneOpen ? (
    <RunTasksPane run={work?.activeRun ?? null} onClose={() => setTasksPaneWanted(false)} />
  ) : activeArtifact ? (
    // `contents`: el envoltorio no participa del layout; sólo lleva la marca.
    <div className="contents" data-private={isFromPrivateReply(history, activeArtifact.id) ? "" : undefined}>
      <ArtifactCanvas
        artifact={activeArtifact}
        onClose={() => {
          setCanvasExpanded(false);
          setActiveArtifact(null);
        }}
        expanded={canvasExpanded}
        onToggleExpanded={() => setCanvasExpanded((v) => !v)}
      />
    </div>
  ) : null;

  // Split view: chat left, side panel right (stacked on mobile), divider drag-resizes.
  return (
    <CanvasSplitView
      chat={chatContent}
      side={sidePanel}
      sideExpanded={canvasExpanded && Boolean(activeArtifact)}
      {...(tasksPaneOnly ? { storageKey: "daimon_tasks_split", defaultChatPct: 72 } : {})}
    />
  );
}
