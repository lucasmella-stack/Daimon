import { useLiveDictation } from "../hooks/useLiveDictation";
import type { DictationLive } from "../hooks/useVoiceTypes";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ConnectorId } from "../app/connectors";
import { cloneCommand, withoutCredentials } from "../app/git";
import { notify, promptText } from "../app/notify";
import { teamChoiceFor, type AgentModelChoice } from "../app/agentModels";
import { teamOption, useTeamSelection } from "../app/teamChoice";
import { listCliAgents } from "../app/cliAgentsApi";
import { logger } from "../app/logger";
import { installedPrograms, useProgramSelection, type ProgramOption } from "../app/programChoice";
import {
  parseAgentInputCommand,
  type AgentAttachment,
  type AgentInputCommand,
} from "../app/agentCommands";
import { runHostCommand } from "../app/hostCommands";
import type { ChatModelOption } from "../app/models";
import { argosLayout, type Rect } from "../app/argosLayout";
import { closePane, openPane, PANE_ORDER, type PaneId } from "../app/paneStack";
import type { ChatRoutingMode } from "../app/chat/payload";
import { getBackendHost } from "../app/remote";
import { connectedCount, contextUsage, diffTotals, liveContextUsage, lastCodeDiffId, sessionRuns } from "../app/runSummary";
import type { EditorTheme } from "../hooks/useEditorTheme";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { askedKeys } from "../app/projectVault";
import { useArgosSizes } from "../hooks/useArgosSizes";
import { useProjectVault } from "../hooks/useProjectVault";
import { useElementHeight, useElementWidth } from "../hooks/useElementWidth";
import { useModelTags } from "../hooks/useModelTags";
import { useCurrentBranch } from "../hooks/useCurrentBranch";
import { useRunDiff } from "../hooks/useRunDiff";
import { useProviderConnections } from "../hooks/useProviderConnections";
import { useSplitPane } from "../hooks/useSplitPane";
import { usePtyTerminal } from "../hooks/usePtyTerminal";
import { TERMINAL_REQUEST_EVENT, takeTerminalRequests } from "../app/terminalInbox";
import { isLocalWorkspaceId, useLocalDirectoryWorkspace } from "../hooks/useLocalDirectoryWorkspace";
import { isAbsoluteWorkspace, useExternalWorkspaceFiles, workspaceLabelFor } from "../hooks/useExternalWorkspaceFiles";
import { isTauriRuntime } from "../app/embeddedBrowser";
import { pickWorkFolder } from "../app/workFolder";
import { findNodeByPath, useWorkspaceFiles } from "../hooks/useWorkspaceFiles";
import type { AgentRunSummary, AgentSessionSummary } from "@daimon/core";
import type { ForkSeed, PendingApproval, RunArtifact, RunTaskDetail } from "../hooks/useAgentKernel";
import { AgentPrompt } from "./editor/AgentPrompt";
import type { WorkspaceChoice } from "./editor/FolderPane";
import { useStickToBottom } from "../hooks/useStickToBottom";
import { RunApprovals } from "./editor/RunView";
import { runSuggestions, type RunSuggestion } from "../app/runSuggestions";
import { EarlierRuns } from "./editor/EarlierRuns";
import { ProjectChip } from "./editor/ProjectChip";
import { RunTranscript, type RunAnswerActions } from "./editor/RunTranscript";
import { ForkOrigin } from "./editor/ForkOrigin";
import { isFinished } from "../app/runStatus";
import { terminalText } from "../app/runSteps";
import { PaneStackView } from "./editor/PaneStackView";
import { ChatToolbar, type ChatSessionActions, type SessionSwitcher } from "./editor/ChatToolbar";
import { ArgosLine } from "./editor/OpenInWindow";
import { ArgosBoard, rectStyle } from "./editor/ArgosBoard";
import { ArgosDaimon, type ArgosDaimonLink } from "./editor/ArgosDaimon";
import { PaneTabs } from "./editor/PaneTabs";
import { SplitHandle } from "./editor/SplitHandle";
import { SidebarRestore } from "./editor/SidebarRestore";
import { RunTasksPane, useRunTasks } from "./editor/RunBanner";
import { useSidebarCollapsed } from "./shell/sidebarCollapsed";
import { useTitleBarSlot } from "./shell/titleBarSlot";
import { SummaryPane, type SummaryPaneProps } from "./editor/SummaryPane";
import { Popover } from "./ui/Popover";
import { uploadAttachment } from "../app/agentAttachments";
import { isInstalledApp } from "../app/installedApp";
import { useClaudeConnectorCount } from "../hooks/useClaudeConnectorCount";
import { terminalSelectionFile } from "../app/terminalSelection";
import { pickedElementsFile, type PickedElement } from "../app/pickedElements";
import { photoSrc, type PhotoAttachment } from "../app/photoAttachment";
import { useAgentPhotos } from "../hooks/useAgentPhotos";
import { MarkupEditor } from "./markup/MarkupEditor";
import { messageOf } from "../app/errorText";

interface EditorPanelProps {
  /** Effective surface theme (manual or resolved by the night schedule). */
  theme?: EditorTheme;
  /** Switchable model roster (local + cloud tiers) and the active selection. */
  models: ChatModelOption[];
  modelId: string;
  onSelectModel: (id: string) => void;
  selectedLocalModelId?: string;
  selectedCloudModelId?: string;
  onSelectLocalModel?: (id: string) => void;
  onSelectCloudModel?: (id: string) => void;
  modelMode: ChatRoutingMode;
  onModeChange: (mode: ChatRoutingMode) => void;
  remoteReady?: boolean;
  cloudStatusText?: string;
  onManageModels?: () => void;
  /** El `+` del prompt abre Ajustes en un complemento. */
  /** `null` = la página de conexiones, sin marcar ninguna. */
  onConnect?: (id: ConnectorId | null) => void;
  /** Starts a durable, Git-isolated coding team without leaving the Editor. */
  onStartTeam?: (
    text: string,
    workspace: string,
    attachmentIds: string[] | undefined,
    choice: AgentModelChoice,
  ) => Promise<void>;
  /** Runs a terse control command and returns terminal-friendly output. */
  onAgentCommand?: (command: AgentInputCommand) => Promise<string>;
  /** The active session's run, drawn in the centre pane above the prompt. */
  activeRun?: AgentRunSummary | null;
  /** Los pedidos anteriores de la misma sesión, arriba del activo. */
  earlierRuns?: readonly AgentRunSummary[];
  /** La carpeta del borrador de «Nuevo», mientras no hay sesión. */
  draftWorkspace?: string | null;
  pendingApprovals?: PendingApproval[];
  runNotice?: string | null;
  artifacts?: RunArtifact[];
  /** Tareas de la ejecución activa: son el cuerpo de la conversación. */
  runTasks?: RunTaskDetail[];
  /** Confirma que el diff con este checksum se mostró en pantalla. */
  onDiffReviewed?: (checksum: string) => void;
  /** El checksum que el kernel tiene por revisado en la corrida de este chat. */
  reviewedChecksum?: string | null;
  /** Publishes the selected repository/workspace to the Agent Kernel shell. */
  onWorkspaceChange?: (workspace: string) => void;
  /** Las corridas de todas las sesiones y la abierta: el Resumen cuenta las de ésta. */
  runs?: AgentRunSummary[];
  activeSessionId?: string | null;
  /** El nombre de la sesión abierta, para la barra del chat; `null` si es nueva. */
  sessionTitle?: string | null;
  /** La sesión abierta y sus acciones, para el ⋮ de la barra del chat. */
  activeSession?: AgentSessionSummary | null;
  sessionActions?: ChatSessionActions;
  /** Bifurcar una respuesta: abre un borrador de sesión nueva con ella como contexto. */
  onForkAnswer?: (seed: ForkSeed) => void;
  /** La respuesta desde la que se bifurcó el borrador abierto, y cómo descartarla. */
  /** Este Editor recibe los comandos pedidos para la Terminal desde otra parte de la app: sólo el principal. */
  takesTerminalRequests?: boolean;
  forkSeed?: ForkSeed | null;
  /** De dónde viene la sesión abierta si nació de una bifurcación: queda arriba del hilo, atenuado. */
  forkOrigin?: ForkSeed | null;
  onClearFork?: () => void;
  /** En vista dividida: la × de la barra cierra este chat. */
  onClose?: () => void;
  /** Abre una sesión nueva: con la barra lateral escondida, su `+` vive en la barra de arriba. */
  onNewSession?: () => void;
  /**
   * Guardar la carpeta para el próximo arranque. Sólo la ventana principal: la
   * de una sesión y el lado derecho de la vista dividida no la pisan.
   */
  rememberWorkspace?: boolean;
  /**
   * El navegador embebido es uno solo en la ventana (un webview nativo): en vista
   * dividida lo tiene un chat por vez. `false` lo cierra acá; abrirlo avisa con
   * `onClaimBrowser` para que el otro lo cierre.
   */
  browserAllowed?: boolean;
  /** Paneles que esta ventana no ofrece (la de una sesión no tiene Navegador: el webview nativo es de la principal). */
  hiddenPanes?: PaneId[];
  /** En el modo Argos, el color de la sesión: los paneles se ven como cubos y pantallas con cables. */
  argosColor?: string | null;
  /** Daimon en el tablero de Argos: su nodo, y lo que hace falta para hablarle ahí. */
  argosDaimon?: ArgosDaimonLink | null;
  onClaimBrowser?: () => void;
  /** Lleva a donde se configura la conexión remota (Cerebro → Conexiones). */
  onOpenRemote?: () => void;
  /** Mic in the prompt: dictation, same behavior as the chat panel's mic. */
  onDictate?: (onText: (text: string) => void, live: DictationLive) => void;
  isDictating?: boolean;
  /** Los paneles con que arranca: la primera columna abre el Resumen; las de al lado, nada. */
  initialPanes?: PaneId[];
  /** Avisa si la columna de paneles está abierta: la columna de la sesión pide más ancho. */
  onPanelOpenChange?: (open: boolean) => void;
  /** La ⌄ del nombre: cambiar la sesión de esta columna por otra. */
  switcher?: SessionSwitcher;
}

const WORKSPACE_KEY = "daimon.workspace.scope";
/** Cuánto queda a la vista el acuse de aprobar o rechazar un permiso. */
const ACK_MS = 4000;
/** Lo que acepta el host en un pedido. */
const MAX_ATTACHMENTS = 10;
const DEFAULT_PANES: PaneId[] = ["summary"];
/** El chat nunca menos de esto; la columna de pestañas tampoco de MIN_PANEL_PX. */
const MIN_CHAT_PX = 340;
const MIN_PANEL_PX = 300;
/** El ancho del Resumen, fijo. */
const SUMMARY_PX = 300;

export function EditorPanel({
  theme = "dark",
  models,
  modelId,
  onSelectModel,
  selectedLocalModelId,
  selectedCloudModelId,
  onSelectLocalModel,
  onSelectCloudModel,
  modelMode,
  onModeChange,
  remoteReady,
  cloudStatusText,
  onManageModels,
  onConnect,
  onStartTeam,
  onAgentCommand,
  activeRun = null,
  earlierRuns = [],
  draftWorkspace = null,
  pendingApprovals = [],
  runNotice = null,
  artifacts = [],
  runTasks = [],
  onDiffReviewed,
  reviewedChecksum = null,
  onWorkspaceChange,
  onDictate,
  isDictating = false,
  runs = [],
  activeSessionId = null,
  onOpenRemote,
  sessionTitle = null,
  activeSession = null,
  sessionActions,
  onForkAnswer,
  takesTerminalRequests = false,
  forkSeed = null,
  forkOrigin = null,
  onClearFork,
  onClose,
  onNewSession,
  rememberWorkspace = true,
  browserAllowed = true,
  hiddenPanes,
  argosColor = null,
  argosDaimon = null,
  onClaimBrowser,
  onPanelOpenChange,
  switcher,
  initialPanes = DEFAULT_PANES,
}: EditorPanelProps) {
  const [promptDraft, setPromptDraft] = useState("");
  const dictation = useLiveDictation(promptDraft, setPromptDraft);
  const toggleDictation = () => {
    if (!isDictating) dictation.begin();
    onDictate?.(dictation.onText, dictation.live);
  };
  // Pila de ventanas abiertas en la columna derecha, de arriba hacia abajo.
  // Arranca con el Resumen.
  const [openPanes, setOpenPanes] = useState<PaneId[]>(initialPanes);
  // El panel al frente (se ve uno por vez, con pestañas). Si se cerró, el último abierto.
  const [focusedPane, setFocusedPane] = useState<PaneId | null>(null);
  // El Resumen no es una pestaña (repetía su ícono y su nombre): va en
  // su columna sin encabezado debajo de la barra de la sesión, o en un desplegable si no entra.
  const summaryOpen = openPanes.includes("summary");
  const tabPanes: PaneId[] = openPanes.filter((pane) => pane !== "summary");
  const activePane = focusedPane && tabPanes.includes(focusedPane) ? focusedPane : (tabPanes[tabPanes.length - 1] ?? null);
  /** Abre un panel y lo pone al frente. En el tablero, `from` (de donde se abrió) sigue a la vista. */
  const showPane = (pane: PaneId, from?: PaneId) => {
    if (pane === "browser" && !openPanes.includes("browser")) onClaimBrowser?.();
    setOpenPanes((prev) => openPane(board && from && prev.includes(from) ? [...closePane(prev, from), from] : prev, pane));
    if (pane !== "summary" || board) setFocusedPane(pane);
    // Con una pantalla completa, la nueva toma su lugar: abierta atrás no se veía.
    setFullPane(shownFull ? pane : null);
  };
  // El archivo abierto lo elige el árbol del panel Carpeta; se edita en
  // la ventana Editor del panel derecho, como en VS Code.
  const [openFilePath, setOpenFilePath] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [attachments, setAttachments] = useState<AgentAttachment[]>([]);
  const photos = useAgentPhotos(uploadAttachment);
  // Lo marcado en el Navegador: espera como ficha y se sube con el pedido.
  const [pickedElements, setPickedElements] = useState<PickedElement[]>([]);
  const [markingPhotoId, setMarkingPhotoId] = useState<string | null>(null);
  /** La captura del Navegador que se está anotando: si se cierra sin guardar, no queda en el pedido. */
  const [annotatingId, setAnnotatingId] = useState<string | null>(null);
  const markingPhoto = markingPhotoId ? photos.photoOf(markingPhotoId) : null;
  // Lo recién mandado se ve en el hilo mientras el host arma la copia del repositorio; antes quedaba en el
  // cuadro con un cartel y parecía que no salía. `after`: la corrida que había al mandarlo.
  const [sending, setSending] = useState<{ text: string; after: string | undefined } | null>(null);
  const [promptFeedback, setPromptFeedback] = useState<{
    tone: "info" | "success" | "error";
    text: string;
    /** Un acuse («Aprobado.»): se va solo. Un resultado o un error se quedan hasta el próximo pedido. */
    brief?: boolean;
  } | null>(null);
  // «Aprobado.» quedaba en el cuadro con el pedido siguiente a la vista y con la corrida ya
  // terminada (20/11/2026): lo que pasó ya lo dice el hilo.
  useEffect(() => {
    if (!promptFeedback?.brief) return;
    const timer = window.setTimeout(
      () => setPromptFeedback((current) => (current === promptFeedback ? null : current)),
      ACK_MS,
    );
    return () => window.clearTimeout(timer);
  }, [promptFeedback]);

  // Otro chat tomó el navegador embebido (hay uno solo en la ventana): éste lo cierra.
  useEffect(() => {
    if (!browserAllowed) setOpenPanes((prev) => closePane(prev, "browser"));
  }, [browserAllowed]);

  const filesApi = useWorkspaceFiles();
  const localWorkspace = useLocalDirectoryWorkspace();
  const providerConnections = useProviderConnections();
  const modelTags = useModelTags();
  // El Equipo elegido en el selector: mientras lo esté, las corridas del
  // editor piden `team`; elegir un modelo concreto lo suelta.
  const [teamSelected, selectTeam] = useTeamSelection();
  // Claude Code como opción del selector, si está instalado en esta máquina. Se relee al abrir
  // el desplegable: se puede instalar con la app abierta.
  // Las tareas de la corrida en una columna al costado, como en Work.
  const [tasksPaneOpen, setTasksPaneOpen] = useState(false);
  const [programSelected, selectProgram] = useProgramSelection();
  const [programs, setPrograms] = useState<ProgramOption[]>([]);
  const refreshPrograms = useCallback(() => {
    listCliAgents()
      .then(({ clis }) => setPrograms(installedPrograms(clis)))
      // Un host viejo o caído no ofrece programas; el resto del selector sigue igual.
      .catch((error: unknown) => {
        logger.warn("editor: no se pudo saber qué programas hay instalados", error);
        setPrograms([]);
      });
  }, []);
  useEffect(refreshPrograms, [refreshPrograms]);
  // Guardado pero ya desinstalado: no viaja.
  const activeProgram = programs.some((item) => item.id === programSelected) ? programSelected : null;
  const team = useMemo(
    () => teamOption(modelTags.tags, providerConnections, modelTags.error),
    [modelTags.tags, modelTags.error, providerConnections],
  );

  // Workspace activo: '' = repo completo; una carpeta raíz scopea el árbol.
  // Cada pedido arranca una sesión en esta carpeta, así que es la de la sesión
  // abierta: al abrirla o pasar a otra, el editor se mueve a su carpeta.
  // Del host puede llegar sin carpeta: entonces se queda la que estaba.
  // Sin sesión, el borrador de «Nuevo» trae la carpeta en la que va a nacer.
  const sessionWorkspace = typeof activeSession?.workspace === "string"
    ? activeSession.workspace
    : activeSession == null && draftWorkspace ? draftWorkspace : null;
  const [workspace, setWorkspace] = useState(
    () => sessionWorkspace ?? localStorage.getItem(WORKSPACE_KEY) ?? "",
  );
  const sessionId = activeSession?.id ?? (draftWorkspace != null ? `borrador:${draftWorkspace}` : null);
  const [followedSession, setFollowedSession] = useState(sessionId);
  if (sessionId !== followedSession) {
    setFollowedSession(sessionId);
    if (sessionWorkspace !== null) setWorkspace(sessionWorkspace);
  }
  const selectWorkspace = (next: string) => {
    setWorkspace(next);
    setPromptFeedback(null);
  };
  useEffect(() => {
    if (rememberWorkspace) localStorage.setItem(WORKSPACE_KEY, workspace);
  }, [rememberWorkspace, workspace]);

  const needsFolder = workspace === "" && isInstalledApp();
  const claudeConnectors = useClaudeConnectorCount(
    activeProgram?.startsWith("claude-code") && !needsFolder && !isLocalWorkspaceId(workspace) ? workspace : null,
  );

  // Una carpeta abierta desde el navegador no tiene ruta en el host: esa terminal abre en la raíz.
  const terminal = usePtyTerminal(isLocalWorkspaceId(workspace) ? "" : workspace);
  // Un comando pedido desde otra parte de la app (Agentes: instalar o abrir un CLI): se muestra
  // la Terminal y se escribe ahí. Vale tanto si el pedido llegó antes de montar como después.
  const typeInTerminal = terminal.type;
  useEffect(() => {
    // Con varias columnas hay varios Editores montados: los pedidos van al principal, no al
    // primero que escuche (terminaban en la terminal de otra sesión).
    if (!takesTerminalRequests) return;
    const deliver = () => {
      const requests = takeTerminalRequests();
      if (requests.length === 0) return;
      setOpenPanes((prev) => openPane(prev, "terminal"));
      setFocusedPane("terminal");
      for (const request of requests) typeInTerminal(request.text, request.run);
    };
    deliver();
    window.addEventListener(TERMINAL_REQUEST_EVENT, deliver);
    return () => window.removeEventListener(TERMINAL_REQUEST_EVENT, deliver);
  }, [takesTerminalRequests, typeInTerminal]);

  useEffect(() => {
    onWorkspaceChange?.(workspace);
  }, [onWorkspaceChange, workspace]);

  useEffect(() => {
    // Wait for the IndexedDB restore to settle before deciding the saved local
    // workspace is gone — otherwise a view switch would wipe the selection.
    if (localWorkspace.restoring) return;
    if (isLocalWorkspaceId(workspace) && !localWorkspace.isOpen) {
      selectWorkspace("");
    }
  }, [localWorkspace.isOpen, localWorkspace.restoring, workspace]);
  // Carpetas visibles del repo + repos clonados bajo repos/ (las ocultas no suman).
  const rootDirs = useMemo(() => {
    const tops = filesApi.files.filter((f) => f.isDir && !f.name.startsWith("."));
    const cloned =
      tops
        .find((f) => f.path === "repos")
        ?.children?.filter((c) => c.isDir)
        .map((c) => c.path) ?? [];
    return [...tops.map((f) => f.path), ...cloned];
  }, [filesApi.files]);

  // Una carpeta de afuera del repo (ruta absoluta): su árbol lo da `/v1/workspace`. Antes se
  // mostraban los archivos de Daimon (16/11: una sesión de tienda).
  const externalRoot = isAbsoluteWorkspace(workspace) ? workspace : null;
  const externalFiles = useExternalWorkspaceFiles(externalRoot);

  const scopedFilesApi = useMemo(() => {
    if (externalRoot) return externalFiles;
    if (isLocalWorkspaceId(workspace) && localWorkspace.isOpen) {
      return localWorkspace.filesApi;
    }
    if (!workspace) return filesApi;
    const scope = findNodeByPath(filesApi.files, workspace);
    return scope?.isDir && scope.children ? { ...filesApi, files: scope.children } : filesApi;
  }, [externalFiles, externalRoot, filesApi, localWorkspace.filesApi, localWorkspace.isOpen, workspace]);

  /** Devuelve la carpeta que quedó elegida, o `null` si se cerró sin elegir. */
  const openLocalFolder = async (): Promise<string | null> => {
    // En la app de escritorio, el selector nativo (como en Work): el del navegador no existe en
    // WebKitGTK y decía «requiere Chrome/Edge o la app de escritorio» (16/11).
    if (isTauriRuntime()) {
      const picked = await pickWorkFolder();
      if (!picked) return null;
      selectWorkspace(picked);
      showPane("folder");
      terminal.notify(`Carpeta abierta: ${picked}`);
      return picked;
    }
    const opened = await localWorkspace.open();
    if (!opened) return null;
    selectWorkspace(opened.id);
    showPane("folder");
    terminal.notify(`Carpeta abierta: ${opened.name}`);
    return opened.id;
  };

  // Clonar un repo lo deja en repos/<nombre> y lo selecciona como workspace.
  const cloneRepo = async () => {
    const raw = await promptText({ title: "URL del repo a clonar (https o ssh):" });
    const url = raw?.trim();
    if (!url) return;
    // Validado y con `--`: lo pegado no puede entrar como opción de git (ver cloneCommand).
    const clone = cloneCommand(url);
    if (!clone) {
      notify("Pegá una URL https://, ssh:// o git@host:usuario/repo.", "error");
      return;
    }
    const { command, name } = clone;
    terminal.notify(`Clonando ${withoutCredentials(url)} en repos/${name}...`);
    const result = await runHostCommand(command);
    if (result.exitCode === 0) {
      await filesApi.refresh();
      selectWorkspace(`repos/${name}`);
      showPane("folder");
      terminal.notify(`Repo clonado y abierto: repos/${name}`);
    } else {
      const detail = (result.stderr || result.stdout).trim().split("\n").pop() ?? "error";
      terminal.notify(`Clone falló: ${detail}`);
    }
  };

  // Hero width as % of the row; the divider between panes is the drag handle.
  const containerRef = useRef<HTMLDivElement | null>(null);
  // El panel va al costado del chat salvo en un ancho de teléfono (antes, sólo
  // desde 1280 px, y en una ventana partida en dos quedaba abajo del chat).
  // Al costado salvo en un ancho de teléfono, y también según el ancho de ESTA columna: con varias
  // sesiones lado a lado, un chat de 340 px más un panel de 300 no entran en menos (7/11).
  const wideViewport = useMediaQuery("(min-width: 768px)");
  const columnWidth = useElementWidth(containerRef);
  const columnHeight = useElementHeight(containerRef);
  // El tablero de Argos. Sin lugar para armarlo (varias columnas, ventana angosta) queda la vista de siempre.
  const [fullPane, setFullPane] = useState<PaneId | null>(null);
  // Una carpeta abierta desde el navegador no tiene ruta en el host, y sin ruta no hay bóveda.
  const hasVault = !isLocalWorkspaceId(workspace);
  const boardPanes = PANE_ORDER.filter(
    (pane) => pane !== "files" && (pane !== "vault" || hasVault) && !hiddenPanes?.includes(pane),
  );
  const boardOpen = focusedPane && openPanes.includes(focusedPane) ? [...closePane(openPanes, focusedPane), focusedPane] : openPanes;
  const argosSizes = useArgosSizes();
  const [daimonOpen, setDaimonOpen] = useState(false);
  const daimonOut = argosDaimon?.out ?? false;
  const daimonShown = daimonOpen && !daimonOut;
  // Al volver queda en su nodo: guardarlo con la ✕ de la bola no puede abrirlo acá.
  useEffect(() => {
    if (daimonOut) setDaimonOpen(false);
  }, [daimonOut]);
  const board =
    argosColor && columnWidth !== null && columnHeight !== null
      ? argosLayout({ width: columnWidth, height: columnHeight, panes: boardPanes, open: boardOpen, sizes: argosSizes.sizes, daimon: argosDaimon && (daimonShown ? "open" : "node") })
      : null;
  // Lo que pidió la corrida y todavía no está guardado: lo pide el que programa y suele cerrar el que revisa.
  const answers = runTasks.filter((task) => !task.error && isFinished(task.status)).map((task) => task.output).join("\n");
  const asked = useMemo(() => askedKeys(answers), [answers]);
  const vault = useProjectVault(workspace, hasVault && (board !== null || openPanes.includes("vault") || asked.length > 0));
  // Si no se pudo leer también se muestra: al abrir la Bóveda se ve por qué.
  const missingKeys = vault.names || vault.error ? asked.filter((name) => !vault.names?.includes(name)) : [];
  const shownFull = board && fullPane && openPanes.includes(fullPane) ? fullPane : null;
  const boardRects: Partial<Record<PaneId, Rect>> = Object.fromEntries(
    (board?.nodes ?? []).filter((node) => node.open).map((node) => [node.pane, node.rect]),
  );
  if (shownFull) boardRects[shownFull] = { x: 0, y: 0, w: columnWidth!, h: columnHeight! };
  useEffect(() => {
    if (!shownFull) return;
    const onKey = (event: KeyboardEvent) => {
      // En la Terminal, Escape es de lo que está corriendo (vim, menos).
      if (event.key !== "Escape" || event.defaultPrevented || (event.target as HTMLElement).closest?.(".xterm")) return;
      setFullPane(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shownFull]);
  const isSideBySide = wideViewport && (columnWidth === null || columnWidth >= 640);
  const split = useSplitPane({
    storageKey: "daimon.editorwindow.split",
    defaultSize: 50,
    min: 28,
    max: 72,
  });


  // La sugerencia de la corrida (ver `runSuggestions`): gris en el cuadro vacío, Tab
  // la escribe y Enter la hace. Si se cambia el texto, es un pedido como cualquiera.
  // La corrida que se integró desde acá: la foto de una corrida terminada no se
  // repregunta, así que el comprobante del host no llegaría a tiempo.
  const [integratedRunId, setIntegratedRunId] = useState<string | null>(null);
  const isActive = (id: string | null) => Boolean(activeRun) && id === activeRun?.id;
  const suggestion =
    runSuggestions(
      activeRun ?? null,
      isActive(integratedRunId) ? [...(artifacts ?? []), { kind: "integration-receipt" }] : (artifacts ?? []),
      // Revisado lo dice el kernel: la persona lo marcó en Cambios.
      { reviewed: Boolean(reviewedChecksum) },
    )[0] ?? null;
  const acceptedSuggestion = useRef<RunSuggestion | null>(null);

  // El cuadrado del cuadro: para la corrida sin dejar cartel; el aviso de arriba dice «Cancelada».
  const stopRun = () => {
    if (!onAgentCommand) return;
    onAgentCommand({ name: "cancel", argument: "" }).catch((error: unknown) =>
      setPromptFeedback({ tone: "error", text: `No se pudo detener: ${messageOf(error)}` }),
    );
  };

  const runCommand = async (command: AgentInputCommand) => {
    if (!onAgentCommand) return;
    setSubmitting(true);
    try {
      const text = await onAgentCommand(command);
      setPromptFeedback({ tone: "success", text, brief: command.name === "approve" || command.name === "reject" });
      if (command.name === "finish") setIntegratedRunId(activeRun?.id ?? null);
      setPromptDraft("");
    } catch (error) {
      // Un comando que falla se dice: la persona tiene que ver por qué no se integró.
      setPromptFeedback({ tone: "error", text: messageOf(error) });
    } finally {
      setSubmitting(false);
    }
  };

  const submitPrompt = async () => {
    const text = promptDraft.trim();
    const accepted = acceptedSuggestion.current;
    acceptedSuggestion.current = null;
    if (accepted && text === accepted.label && !submitting) {
      if (accepted.action.kind === "command") {
        await runCommand(accepted.action.command);
        return;
      }
      if (accepted.action.kind === "pane") {
        showPane("diff");
        setPromptDraft("");
        return;
      }
    }
    if (!text || !onStartTeam || submitting) return;
    setSubmitting(true);
    setPromptFeedback(null);
    const command = onAgentCommand ? parseAgentInputCommand(text) : null;
    // Recién instalado no hay carpeta: se pide ahora y el pedido sigue. Antes fallaba con un error de Git.
    const target = needsFolder && !command ? await openLocalFolder() : workspace;
    if (target === null) {
      setSubmitting(false);
      return;
    }
    // Todo lo que va con el pedido sale del cuadro ahora: lo que se escriba o se pegue mientras se manda
    // es del siguiente.
    const sent = { attachments, picked: pickedElements, photos: command ? [] : photos.take() };
    if (!command) {
      setSending({ text, after: activeRun?.id });
      setPromptDraft("");
      setAttachments([]);
      setPickedElements([]);
    }
    try {
      if (command && onAgentCommand) {
        terminal.notify(await onAgentCommand(command));
        setPromptDraft("");
        return;
      }
      const photoIds = await photos.uploadAll(sent.photos);
      const pickedIds = sent.picked.length > 0 ? [(await uploadAttachment(pickedElementsFile(sent.picked))).id] : [];
      await onStartTeam(
        text,
        target,
        [...sent.attachments.map((item) => item.id), ...photoIds, ...pickedIds],
        teamChoiceFor({
          mode: modelMode,
          canUseRemoteModels: Boolean(remoteReady),
          cloudModelId: selectedCloudModelId,
          connections: providerConnections,
          team: teamSelected,
          program: activeProgram,
        }),
      );
      // Sin cartel verde en el cuadro: el aviso de la corrida, justo arriba, ya dice que arrancó y
      // cómo va.
      terminal.notify("Equipo iniciado. El progreso aparece en el panel del editor.");
    } catch (error) {
      // No salió: vuelve al cuadro, arriba de lo que ya haya escrito ahí.
      if (!command) {
        setPromptDraft((current) => (current.trim() ? `${text}\n${current}` : text));
        setAttachments((current) => [...sent.attachments, ...current]);
        setPickedElements((current) => [...sent.picked, ...current]);
        photos.giveBack(sent.photos);
      }
      const detail = messageOf(error);
      const actionable = /git|repository|repositorio|worktree/i.test(detail)
        ? `${detail} Elegí “Clonar repo…” y trabajá sobre repos/<nombre>; las carpetas sueltas sirven para editar, pero el equipo necesita Git para aislar y revisar cambios.`
        : detail;
      setPromptFeedback({ tone: "error", text: `No se pudo iniciar: ${actionable}` });
      terminal.notify(
        `No se pudo iniciar el equipo: ${detail}`,
      );
    } finally {
      setSending(null);
      setSubmitting(false);
    }
  };

  const attachFiles = async (files: FileList | File[]) => {
    const available = Math.max(0, MAX_ATTACHMENTS - attachments.length - photos.photos.length - (pickedElements.length > 0 ? 1 : 0));
    for (const file of Array.from(files).slice(0, available)) {
      // Las imágenes esperan como miniatura (se marcan y se suben al mandar).
      if (await photos.add(file)) continue;
      try {
        const uploaded = await uploadAttachment(file);
        setAttachments((current) => [...current, uploaded]);
        setPromptFeedback(null);
      } catch (error) {
        const detail = messageOf(error);
        setPromptFeedback({
          tone: "error",
          text: `No se pudo adjuntar ${file.name}: ${detail}`,
        });
        terminal.notify(
          `No se pudo adjuntar ${file.name}: ${detail}`,
        );
      }
    }
  };

  const attachTerminal = (text: string) => {
    if (attachments.length + photos.photos.length + (pickedElements.length > 0 ? 1 : 0) >= MAX_ATTACHMENTS) {
      setPromptFeedback({ tone: "error", text: `Entran hasta ${MAX_ATTACHMENTS} adjuntos por pedido.` });
      return;
    }
    const tab = terminal.tabs.find((item) => item.id === terminal.activeId);
    void attachFiles([terminalSelectionFile(text, tab?.label ?? "daimon", attachments.map((item) => item.name))]);
  };

  /** La página del Navegador como foto del pedido, ya abierta para marcarla. */
  const annotatePage = (photo: PhotoAttachment) => {
    if (attachments.length + photos.photos.length + (pickedElements.length > 0 ? 1 : 0) >= MAX_ATTACHMENTS) {
      throw new Error(`Entran hasta ${MAX_ATTACHMENTS} adjuntos por pedido.`);
    }
    const id = photos.addPhoto(photo, "pagina.png");
    setAnnotatingId(id);
    setMarkingPhotoId(id);
  };

  /** La terminal que corre el servidor de la página. */
  const showServerLogs = (port: number) => {
    showPane("terminal");
    if (!terminal.showPort(port)) {
      terminal.notify(`Ninguna de estas terminales nombra el puerto ${port}: ese servidor se arrancó en otro lado.`);
    }
  };

  const openFile = (path: string, from?: PaneId) => {
    setOpenFilePath(path);
    showPane("files", from);
  };

  // Abre en lo último de la sesión y lo sigue mientras corre, salvo que se haya subido a leer.
  const transcriptScroll = useStickToBottom<HTMLDivElement>(
    activeSession?.id ?? null,
    `${sending ? "mandando" : ""}:${earlierRuns.length}:${activeRun?.id ?? ""}:${runTasks.length}:${runTasks.at(-1)?.status ?? ""}:${runTasks.at(-1)?.output.length ?? 0}`,
  );

  const workspaceChoices: WorkspaceChoice[] = [
    // En la app instalada la carpeta de Daimon es el programa: ahí no hay nada que editar.
    ...(isInstalledApp() ? [] : [{ id: "", label: "daimon", hint: "repo completo" }]),
    ...(localWorkspace.isOpen
      ? [{
          id: localWorkspace.id,
          label: localWorkspace.name,
          hint: localWorkspace.isRepo ? "carpeta local · repo git" : "carpeta local",
        }]
      : []),
    ...rootDirs.filter((dir) => !isInstalledApp() || dir.startsWith("repos/")).map((dir) => ({
      id: dir,
      label: dir.startsWith("repos/") ? dir.slice("repos/".length) : `daimon/${dir}`,
      hint: dir.startsWith("repos/") ? "repo clonado" : "carpeta",
    })),
  ];

  const folderLabel = needsFolder ? "Elegir carpeta" : workspaceLabelFor(workspace, workspaceChoices);

  // La columna derecha existe mientras haya algún panel abierto; la barra del
  // chat los abre y cierra (antes había un botón para plegarla).
  // La columna de pestañas existe mientras haya algún panel abierto aparte del Resumen.
  const stackPanes = board ? PANE_ORDER.filter((pane) => openPanes.includes(pane)) : tabPanes;
  const panelOpen = stackPanes.length > 0;
  const closeSummary = useCallback(() => setOpenPanes((prev) => closePane(prev, "summary")), []);
  // Un toque abre el panel (o lo trae al frente); otro, ya al frente, lo cierra. El Resumen, que no
  // tiene pestaña, se abre y se cierra: fijo, su columna; angosto, su desplegable (que no toca si la
  // columna estaba abierta: al volver a ensanchar la ventana sigue ahí).
  const togglePaneFromBar = (pane: PaneId) => {
    if (pane === "summary") {
      if (!summaryDocked) setSummaryPopover((open) => !open);
      else if (summaryShown) closeSummary();
      else {
        // Tareas estaba en su lugar: el Resumen lo recupera.
        if (!tasksBesideSummary) setTasksPaneOpen(false);
        showPane("summary");
      }
    } else if (!openPanes.includes(pane) || pane !== activePane) showPane(pane);
    else setOpenPanes((prev) => closePane(prev, pane));
  };
  const showSplitLayout = isSideBySide && panelOpen && !board;
  // Fijo al costado del chat si entran el chat, el Resumen y (si está) la columna de pestañas; si no,
  // se despliega desde su botón.
  const summaryDocked =
    !board && isSideBySide && (columnWidth === null || columnWidth >= MIN_CHAT_PX + SUMMARY_PX + (panelOpen ? MIN_PANEL_PX : 0));
  // Tareas pide el mismo lugar que el Resumen fijo. Si no entran los dos, toma el suyo y al cerrarla
  // el Resumen vuelve: antes, con el Resumen abierto, el botón de expandir no aparecía.
  const tasksDocked = summaryDocked;
  const tasksBesideSummary =
    columnWidth === null || columnWidth >= MIN_CHAT_PX + SUMMARY_PX * 2 + (panelOpen ? MIN_PANEL_PX : 0);
  const tasksPaneShown = tasksPaneOpen && tasksDocked;
  const summaryShown = summaryOpen && summaryDocked && (!tasksPaneShown || tasksBesideSummary);
  const tasksView = useRunTasks(activeRun, { onExpand: tasksDocked ? () => setTasksPaneOpen(true) : undefined });
  // La columna de Tareas también cuenta: en sesiones lado a lado la columna pide lugar (ocr, 16/12).
  const anyPaneOpen = openPanes.length > 0 || tasksPaneShown;
  useEffect(() => {
    onPanelOpenChange?.(anyPaneOpen);
  }, [onPanelOpenChange, anyPaneOpen]);
  const [summaryPopover, setSummaryPopover] = useState(false);
  const summaryVisible = board ? summaryOpen : summaryDocked ? summaryShown : summaryPopover;
  // Los íconos de la barra marcan el Resumen según lo que se ve, no según lo guardado.
  const toolbarPanes: PaneId[] = summaryVisible ? openPane(tabPanes, "summary") : tabPanes;
  const summaryAnchor = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    summaryAnchor.current = containerRef.current?.querySelector<HTMLElement>('[data-pane-toggle="summary"]') ?? null;
  });
  // Donde va el ⋮ de la sesión con un panel abierto: al lado de la × de los paneles.
  const [menuSlot, setMenuSlot] = useState<HTMLElement | null>(null);
  // Donde el panel al frente pone sus controles (las pestañas de la terminal, su + y Limpiar), en
  // la misma fila que su nombre (antes eran dos filas que repetían).
  const [paneHeaderSlot, setPaneHeaderSlot] = useState<HTMLElement | null>(null);
  // En Código la barra lateral plegada se esconde entera y sus dos
  // acciones pasan acá arriba.
  const [sidebarCollapsed, toggleSidebar] = useSidebarCollapsed();
  // En la app de escritorio el botón del costado ya está en la barra de la ventana: no se repite.
  const chromeInTitleBar = useTitleBarSlot() !== null;
  const sidebarHidden = sidebarCollapsed && isSideBySide && Boolean(onNewSession) && !chromeInTitleBar;

  const runLive = Boolean(
    activeRun && !isFinished(activeRun.status),
  );
  // Que el Resumen lea el diff no es revisarlo (eso lo marca la persona en
  // Cambios, y es lo que habilita integrar). Y sólo mientras el Resumen está a
  // la vista: el diff de una corrida viva se repregunta
  // cada 2 s, y nadie tiene que pagarlo con el panel cerrado.
  // Uno solo para el Resumen y Cambios: antes cada uno sondeaba el mismo /diff.
  const diffWanted = summaryVisible || openPanes.includes("diff");
  const diffFallbackId = lastCodeDiffId(artifacts);
  const runDiff = useRunDiff(diffWanted ? (activeRun?.id ?? null) : null, {
    live: runLive,
    fallbackArtifactId: diffFallbackId,
  });
  // La rama la lee git en el repo de Daimon: para un repo clonado o una carpeta
  // local sería otra, así que ahí no se muestra.
  const branch = useCurrentBranch(
    !isLocalWorkspaceId(workspace) && !workspace.startsWith("repos/") && !isAbsoluteWorkspace(workspace),
  );
  // Al pie de cada respuesta: fijar la sesión abierta y seguir desde ahí en una nueva.
  const answerActions: RunAnswerActions | undefined = activeSession
    ? {
        pinned: Boolean(activeSession.pinned),
        onTogglePin: sessionActions ? () => sessionActions.onSetFlags({ pinned: !activeSession.pinned }) : undefined,
        onFork: onForkAnswer ? (objective, answer) => onForkAnswer({ objective, answer }) : undefined,
      }
    : undefined;
  const summary: SummaryPaneProps = {
    workspaceLabel: folderLabel,
    connectors: claudeConnectors,
    onOpenConnectors: () => onConnect?.(null),
    branch,
    remoteHost: getBackendHost(),
    onOpenRemote: () => onOpenRemote?.(),
    hasRun: Boolean(activeRun),
    context: liveContextUsage(runTasks) ?? contextUsage(artifacts),
    running: runTasks.some((task) => task.status === "running"),
    connected: connectedCount(providerConnections),
    onOpenConnections: () => onManageModels?.(),
    artifacts,
    diff: diffTotals(runDiff.files),
    diffState: { error: runDiff.error, archived: runDiff.archived },
    runFinished: Boolean(activeRun) && !runLive,
    onOpenDiff: () => {
      setSummaryPopover(false);
      showPane("diff", "summary");
    },
    onOpenFolder: () => showPane("folder", "summary"),
    onOpenGit: () => showPane("git", "summary"),
    runs: sessionRuns(runs, activeSessionId),
    onOpenTasks: tasksDocked && activeRun ? () => setTasksPaneOpen(true) : undefined,
    now: Date.now(),
  };

  return (
    <div
      ref={containerRef}
      data-editor-theme={theme}
      data-argos-board={board ? "" : undefined}
      className={`relative flex w-full flex-1 min-h-0 flex-col text-(--ed-text) md:flex-row ${board ? "argos-dots" : ""}`}
    >
      {board && argosColor && !shownFull && (
        <ArgosBoard
          layout={board}
          color={argosColor}
          working={runLive}
          behind={openPanes.filter((pane) => !boardRects[pane])}
          asking={missingKeys.length > 0 ? { pane: "vault", reason: `piden ${missingKeys.join(", ")}` } : null}
          onOpen={(pane) => showPane(pane)}
          onResize={(event, handle) => argosSizes.startDrag(event, handle, board, columnWidth!)}
          onResetSize={argosSizes.reset}
        />
      )}
      {board?.daimon && argosDaimon && !shownFull && (
        <ArgosDaimon place={board.daimon} link={argosDaimon} open={daimonShown} onOpenChange={setDaimonOpen} />
      )}
      {/* Hero Cursor-style: la pantallita chica arriba del prompt. Planos full-bleed
          separados por una línea recta que ahora también es el drag handle. */}
      <section
        // En pantalla ancha el chat siempre tiene un ancho en %, para que abrir o cerrar la
        // columna derecha lo achique o agrande con transición en vez de saltar (5/11).
        style={
          board
            ? { ...rectStyle(board.chat), boxShadow: `0 0 0 2px ${argosColor}` }
            : isSideBySide
            ? {
                // Nunca menos de 340 px de chat ni de 300 px de panel, aunque el reparto guardado
                // diga otra cosa: en una ventana partida en dos el chat quedaba de 150 px (5/11).
                width: panelOpen
                  ? `clamp(${MIN_CHAT_PX + (summaryShown ? SUMMARY_PX : 0) + (tasksPaneShown ? SUMMARY_PX : 0)}px, ${split.size}%, calc(100% - ${MIN_PANEL_PX}px))`
                  : "100%",
                flex: "none",
              }
            : undefined
        }
        data-code-chat
        inert={shownFull !== null}
        className={`flex flex-1 min-h-0 min-w-0 flex-col bg-(--ed-chat-bg) ${board ? "absolute overflow-hidden rounded-xl" : "relative"} ${
          split.isDragging || board ? "" : "motion-safe:transition-[width] motion-safe:duration-200 motion-safe:ease-out"
        }`}
      >
        <ChatToolbar
          leading={
            sidebarHidden ? (
              <SidebarRestore onExpand={toggleSidebar} onNewSession={onNewSession} />
            ) : null
          }
          title={sessionTitle}
          openPanes={toolbarPanes}
          hiddenPanes={hiddenPanes}
          onToggle={togglePaneFromBar}
          paneToggles={!board}
          activePane={activePane}
          session={activeSession}
          actions={sessionActions}
          onClose={onClose}
          menuSlot={panelOpen && !board ? menuSlot : null}
          switcher={switcher}
        />

        <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* La conversación arriba, con scroll propio, y el input anclado abajo:
            antes toda la columna estaba
            centrada y la tarjeta de la ejecución peleaba lugar con el input.
            Pegada abajo con `mt-auto` en el primero y no con `justify-end`: con `justify-end` lo que
            sobraba por arriba quedaba fuera del scroll y no se podía subir. */}
        <div
          ref={transcriptScroll.ref}
          onScroll={transcriptScroll.onScroll}
          className="scroll-thick flex min-h-0 flex-1 flex-col items-center gap-3 overflow-y-auto px-4 pb-3 pt-10 [&>:first-child]:mt-auto"
        >
        {activeSession && forkOrigin && <ForkOrigin seed={forkOrigin} settled />}
        <EarlierRuns runs={earlierRuns} answerActions={answerActions} />
        {!activeSession && forkSeed && <ForkOrigin seed={forkSeed} onClear={onClearFork} />}
        {activeRun && (
          <RunTranscript
            objective={activeRun.objective}
            tasks={runTasks}
            live={activeRun.status === "queued" || activeRun.status === "running"}
            answerActions={answerActions}
            missingKeys={{ names: missingKeys, onOpen: () => showPane("vault") }}
            // Un comando del agente se ve en la Terminal: se abre y muestra lo que corrió y lo que salió.
            onOpenTerminal={(step) => {
              showPane("terminal");
              terminal.notify(terminalText(step));
            }}
          />
        )}
        {sending && sending.after === activeRun?.id && <RunTranscript objective={sending.text} tasks={[]} live />}
        {/* Sin la tarjeta de la corrida: lo que se le contesta va como
            sugerencia en el cuadro de texto; las tareas y los resultados, en el Resumen;
            el diff, en Cambios. Lo único que queda acá es lo que pide una respuesta:
            los permisos. */}
        {activeRun && runNotice && <p className="w-full max-w-3xl text-xs text-(--ed-muted)">{runNotice}</p>}
        {activeRun && onAgentCommand && (
          <div className="w-full max-w-3xl">
            <RunApprovals
              pendingApprovals={pendingApprovals ?? []}
              busy={submitting}
              onSend={(command) => void runCommand(command)}
            />
          </div>
        )}
        </div>
        <div className="flex shrink-0 flex-col items-center gap-2 px-4 pb-6">
        {/* Sin lugar para la columna, las tareas se abren arriba del cuadro. Cerradas son un badge debajo (30/11). */}
        {/* Con la columna abierta, el recuadro no repite la misma lista. */}
        {!tasksPaneShown && tasksView.box}
        <AgentPrompt
          onStop={runLive && onAgentCommand ? stopRun : undefined}
          draft={promptDraft}
          onDraftChange={setPromptDraft}
          onSubmit={() => {
            // Enter a mitad del dictado corta el micrófono; mandar ahora perdería el final de la frase.
            if (dictation.isBusy()) {
              if (isDictating) toggleDictation();
              return;
            }
            void submitPrompt();
          }}
          models={models}
          modelId={modelId}
          onSelectModel={onSelectModel}
          selectedLocalModelId={selectedLocalModelId}
          selectedCloudModelId={selectedCloudModelId}
          onSelectLocalModel={onSelectLocalModel}
          onSelectCloudModel={onSelectCloudModel}
          modelMode={modelMode}
          onModeChange={onModeChange}
          remoteReady={remoteReady}
          cloudStatusText={cloudStatusText}
          onManageModels={onManageModels}
          team={team}
          teamSelected={teamSelected}
          onSelectTeam={selectTeam}
          programs={programs}
          selectedProgram={activeProgram}
          onSelectProgram={selectProgram}
          onOpenModelSelect={() => {
            modelTags.refresh();
            refreshPrograms();
          }}
          // Sesión sin pedidos todavía (o el borrador de «Crear»): dónde va a nacer, y se cambia acá.
          leading={
            !activeRun && earlierRuns.length === 0 ? (
              <ProjectChip
                label={folderLabel}
                workspace={workspace}
                workspaces={workspaceChoices}
                onSelect={selectWorkspace}
                onOpenLocalFolder={() => void openLocalFolder()}
              />
            ) : (
              // Con la sesión andando, ahí va el badge de las tareas.
              // Con la columna de Tareas abierta, ella es la vista: el badge no aparece.
              !tasksPaneShown && tasksView.badge
            )
          }
          onConnect={onConnect}
          onDictate={onDictate ? toggleDictation : undefined}
          isDictating={isDictating}
          dictationPending={dictation.pending}
          attachments={attachments}
          onAttachFiles={(files) => void attachFiles(files)}
          onRemoveAttachment={(id) =>
            setAttachments((current) => current.filter((item) => item.id !== id))
          }
          pickedElements={pickedElements}
          onRemovePicked={(id) => setPickedElements((current) => current.filter((item) => item.id !== id))}
          photos={photos.photos}
          onEditPhoto={setMarkingPhotoId}
          onRemovePhoto={photos.remove}
          onPasteImage={(file) => void attachFiles([file])}
          submitting={submitting}
          feedback={promptFeedback}
          suggestion={suggestion?.label ?? null}
          onAcceptSuggestion={() => {
            if (!suggestion) return;
            acceptedSuggestion.current = suggestion;
            setPromptDraft(suggestion.label);
          }}
        />

        </div>
        </div>
        {tasksPaneShown && (
          <div style={{ width: SUMMARY_PX }} className="flex min-h-0 shrink-0 flex-col border-l border-t border-divider">
            <RunTasksPane run={activeRun ?? null} onClose={() => setTasksPaneOpen(false)} />
          </div>
        )}
        {summaryShown && (
          <aside
            aria-label="Resumen"
            style={{ width: SUMMARY_PX }}
            className="flex min-h-0 shrink-0 flex-col border-l border-t border-divider bg-surface-raised"
          >
            <SummaryPane {...summary} />
          </aside>
        )}
        </div>
        <Popover
          open={summaryPopover && !summaryDocked && !board}
          onOpenChange={setSummaryPopover}
          anchorRef={summaryAnchor}
          placement="bottom-end"
          role="dialog"
          aria-label="Resumen"
        >
          <div className="flex max-h-[70vh] w-80 flex-col">
            <SummaryPane {...summary} />
          </div>
        </Popover>
      </section>

      {showSplitLayout && (
        <SplitHandle
          onPointerDown={(e) => split.startDrag(e, containerRef.current)}
          dragging={split.isDragging}
          // La línea arranca debajo de las barras: arriba queda una sola franja.
          headerGap
        />
      )}

      {markingPhotoId && markingPhoto && (
        <MarkupEditor
          src={photoSrc(markingPhoto)}
          onSave={(marked) => {
            photos.replace(markingPhotoId, marked);
            setMarkingPhotoId(null);
            setAnnotatingId(null);
          }}
          onClose={() => {
            if (annotatingId === markingPhotoId) photos.remove(markingPhotoId);
            setMarkingPhotoId(null);
            setAnnotatingId(null);
          }}
        />
      )}

      {/* Panel derecho: lo que se abre desde la barra del chat se apila como
          ventanas, con el ancho arrastrable desde su borde
          izquierdo y el alto de cada ventana desde la línea entre ellas. */}
      {panelOpen && (
        <div
          data-pane-column
          className={
            board
              ? "contents text-ink-soft"
              : `flex min-h-0 w-full flex-1 min-w-0 flex-col overflow-hidden bg-surface-raised text-ink-soft ${
                  showSplitLayout ? "" : "border-t border-divider"
                }`
          }
        >
          {/* Las pestañas de los paneles abiertos (17/12): cada una con su × y la del
              frente marcada; después los controles del panel del frente y el ⋮ de la sesión. */}
          <div hidden={Boolean(board)} className="flex h-10 shrink-0 items-center gap-2 border-b border-divider pl-2 pr-2">
            <PaneTabs
              panes={tabPanes}
              active={activePane}
              ownTabs={["terminal"]}
              onSelect={(pane) => showPane(pane)}
              onClose={(pane) => setOpenPanes((prev) => closePane(prev, pane))}
            />
            <div ref={setPaneHeaderSlot} data-pane-header-slot className="flex min-w-0 flex-1 items-center gap-1" />
            <div ref={setMenuSlot} data-session-menu-slot className="flex items-center empty:hidden" />
          </div>
          <ArgosLine value={board ? argosColor : null}>
          <PaneStackView
            openPanes={stackPanes}
            activePane={activePane}
            board={
              board && argosColor
                ? { rects: boardRects, color: argosColor, full: shownFull, onToggleFull: (pane) => setFullPane(shownFull === pane ? null : pane) }
                : null
            }
            headerSlot={paneHeaderSlot}
            picking={{ elements: pickedElements, onChange: setPickedElements }}
            browserTools={{ annotate: annotatePage, showServerLogs }}
            onClosePane={(pane) => setOpenPanes((prev) => closePane(prev, pane))}
            terminal={terminal}
            onAttachTerminal={attachTerminal}
            scopedFilesApi={scopedFilesApi}
            openFilePath={openFilePath}
            theme={theme}
            onFileSaved={(path) => terminal.notify(`Archivo guardado con éxito: ${path}`)}
            onBackToFolder={() => showPane("folder")}
            runId={activeRun?.id ?? null}
            runLive={runLive}
            onDiffReviewed={onDiffReviewed}
            reviewedChecksum={reviewedChecksum}
            diff={runDiff}
            summary={summary}
            folder={{
              filesApi: scopedFilesApi,
              openFilePath,
              onOpenFile: (path) => openFile(path, "folder"),
              workspace,
              workspaces: workspaceChoices,
              onSelectWorkspace: selectWorkspace,
              onOpenLocalFolder: () => void openLocalFolder(),
              onCloneRepo: () => void cloneRepo(),
            }}
            git={{
              appendOutput: (line) => terminal.notify(line),
              model: modelId,
              onTreeChanged: () => void filesApi.refresh(),
              onOpenFile: (path) => openFile(path, "git"),
              // Una carpeta abierta desde el navegador no tiene ruta en el host: el panel avisa.
              cwd: isLocalWorkspaceId(workspace) ? null : workspace,
            }}
            vault={{
              vault,
              asked: missingKeys,
              // Queda escrito y no se manda: la persona decide si sigue ahora.
              onAnswered: (name) => setPromptDraft((draft) => draft || `Ya está ${name} en la bóveda, seguí.`),
            }}
          />
          </ArgosLine>
        </div>
      )}

    </div>
  );
}

export { parseAgentInputCommand } from "../app/agentCommands";

