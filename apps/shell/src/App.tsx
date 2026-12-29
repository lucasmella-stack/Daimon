import { useEffect, useMemo, useState } from "react";
import { AnswerVoiceContext } from "./app/answerVoice";
import { IconMenu2 } from "@tabler/icons-react";

import { authGateScreen } from "./app/shell/authGate";
import { isExternalScreenActive } from "./app/shell/externalScreen";
import { visibleStreamingReply } from "./app/shell/streamingReply";
import { ShellSidebar } from "./components/ShellSidebar";
import { DesktopOnly } from "./components/shell/DesktopOnly";
import { ShellAuthGate } from "./components/shell/ShellAuthGate";
import { ShellMobileDrawer } from "./components/shell/ShellMobileDrawer";
import { PersonalSettingsSheet } from "./components/settings/PersonalSettingsSheet";
import { VoiceSphereButton } from "./components/shell/VoiceSphereButton";
import { ShellViews } from "./components/shell/ShellViews";
import { buildSidebarProps } from "./components/shell/sidebarProps";
import { useSidebarCollapsed } from "./components/shell/sidebarCollapsed";
import { TitleBarControls } from "./components/shell/TitleBarControls";
import { TitleBarEndPortal, TitleBarPortal, useTitleBarSlot } from "./components/shell/titleBarSlot";
import { AvisosCampana } from "./components/shell/AvisosCampana";
import { ScreenShareChatComposer } from "./components/ScreenShareChatComposer";
import { NoticeHost } from "./components/ui/NoticeHost";
import { DaimonHelp } from "./components/help/DaimonHelp";
import { companionToggle, DEFAULT_COMPANION_REPLY, type CompanionReply } from "./app/companion";
import { hasDesktopScreenWindow } from "./app/desktopScreenOverlay";
import { screenTalkRemote } from "./app/screenTalk";
import { tauriTalkBus } from "./app/screenTalkTauri";
import { DEFAULT_EYE_STYLE, EYE_STYLE_LABELS } from "./components/avatar/eyes";
import { CompanionStartModal } from "./components/companion/CompanionStartModal";
import { DaimonObserver } from "./components/observer/DaimonObserver";
import { useAnswerVoice } from "./hooks/useAnswerVoice";
import { useObserverTriggers } from "./hooks/useObserverTriggers";
import { readIdentity } from "./app/identity";
import { sectionName } from "./app/help/section";
import { useAutomations } from "./hooks/useAutomations";
import { useAgentKernel } from "./hooks/useAgentKernel";
import { useBots } from "./hooks/useBots";
import { useAuthSession } from "./hooks/useAuthSession";
import { useChat } from "./hooks/useChat";
import { useConversationLifecycle } from "./hooks/useConversationLifecycle";
import { useDaimonSettings } from "./hooks/useDaimonSettings";
import { useExternalScreenActions } from "./hooks/useExternalScreenActions";
import { useExternalScreenSignals } from "./hooks/useExternalScreenSignals";
import { useGlobalShortcutActions } from "./hooks/useGlobalShortcutActions";
import { usePushToTalk } from "./hooks/usePushToTalk";
import { useScreenAction } from "./hooks/useScreenAction";
import { useBackedUpChatHistory } from "./hooks/useBackedUpChatHistory";
import { useHost } from "./hooks/useHost";
import { useModelSelection } from "./hooks/useModelSelection";
import type { UsedModel } from "./components/kernel/KernelSidebarStatus";
import { servedLocalModel } from "./app/models";
import { useOneShotPrompts } from "./hooks/useOneShotPrompts";
import { useBotAvisos } from "./hooks/useBotAvisos";
import { useProactiveInbox } from "./hooks/useProactiveInbox";
import { useProactiveThoughts } from "./hooks/useProactiveThoughts";
import { useTrajeAvisos } from "./hooks/useTrajeAvisos";
import { usePropuestasAvisos } from "./hooks/usePropuestasAvisos";
import { useAppAlFrente } from "./hooks/useAppAlFrente";
import { useExternalScreenAvisos } from "./hooks/useExternalScreenAvisos";
import { traerAppAlFrente } from "./app/traerAlFrente";
import { isQuietTime } from "./app/profile";
import type { ProposalTypeId } from "./app/settingsTypes";
import { useShellAppearance } from "./hooks/useShellAppearance";
import { DEFAULT_FONT_SCALE, stepFontScale } from "./app/fontScale";
import { useShellBubble } from "./hooks/useShellBubble";
import { useShellChrome, useShareChatPanel } from "./hooks/useShellChrome";
import { setBrainTab, useBrainTab } from "./hooks/useBrainTab";
import { createLiveFrameStore } from "./app/shell/liveScreenFrame";
import { useShellServices } from "./hooks/useShellServices";
import { useShellVoice } from "./hooks/useShellVoice";
import { useTurnCues } from "./hooks/useTurnCues";
import { TERMINAL_REQUEST_EVENT } from "./app/terminalInbox";
import { OPEN_CONNECTIONS_EVENT } from "./app/openConnections";
import { useViewRouting } from "./hooks/useViewRouting";
import { useVoiceOrchestration } from "./hooks/useVoiceOrchestration";
import { useVoiceErrorNotice } from "./hooks/useVoiceErrorNotice";

export function App() {
  const [editorWorkspace, setEditorWorkspace] = useState(
    () => localStorage.getItem("daimon.workspace.scope") ?? "",
  );

  const [settings, setSettings] = useDaimonSettings();
  const chrome = useShellChrome();
  const { uiHue, setUiHue, editorTheme } = useShellAppearance(settings, setSettings);
  const auth = useAuthSession();
  const host = useHost();

  const { activeView, setActiveView, handleSelectView } = useViewRouting(chrome.openSettings);
  // En la app de escritorio la barra de la ventana tiene los controles del costado (5/11/2026).
  const [sidebarCollapsed, toggleSidebar] = useSidebarCollapsed();
  const chromeInTitleBar = useTitleBarSlot() !== null;
  // El complemento elegido en el + se marca una vez: al salir de Kernel →
  // Conexiones se suelta, y la próxima visita no vuelve a saltar a él.
  const brainTab = useBrainTab();
  const { clearConnectorFocus } = chrome;
  useEffect(() => {
    if (activeView !== "kernel" || brainTab !== "connectors") clearConnectorFocus();
  }, [activeView, brainTab, clearConnectorFocus]);
  const models = useModelSelection({ settings, setSettings, host });
  const voice = useShellVoice(settings, setSettings);
  const answerVoice = useAnswerVoice(voice);


  const chat = useChat({
    mode: models.modelMode,
    model: models.requestModelId,
    localModel: models.selectedLocalModelId,
    cloudModel: models.canUseRemoteModels ? models.selectedCloudModelId : undefined,
  });
  const chatHistory = useBackedUpChatHistory();
  const { harband, health, pwa } = useShellServices();
  const agentKernel = useAgentKernel();
  const bots = useBots();

  useTurnCues(chat.phase);
  // Un comando pedido para la Terminal (instalar o abrir un CLI desde Agentes): la Terminal vive en el Editor.
  useEffect(() => {
    const showEditor = () => setActiveView("editor");
    window.addEventListener(TERMINAL_REQUEST_EVENT, showEditor);
    return () => window.removeEventListener(TERMINAL_REQUEST_EVENT, showEditor);
  }, [setActiveView]);
  // «Conectar» en la barra de un bot: la pestaña del Cerebro ya quedó en Conexiones.
  useEffect(() => {
    const showBrain = () => setActiveView("kernel");
    window.addEventListener(OPEN_CONNECTIONS_EVENT, showBrain);
    return () => window.removeEventListener(OPEN_CONNECTIONS_EVENT, showBrain);
  }, [setActiveView]);

  // Lo que se le señaló a Daimon desde la pantallita: uno por app, lo comparten tres hooks.
  const [liveFrames] = useState(createLiveFrameStore);
  // "Daimon acompañante": antes de sacarlo se pregunta cómo contesta (ver CompanionStartModal).
  const [companionAsk, setCompanionAsk] = useState(false);
  const surface = useVoiceOrchestration({
    chat,
    voice,
    pwa,
    settingsOpen: chrome.settingsOpen,
    setActiveView,
    liveFrames,
  });
  useVoiceErrorNotice(voice.voiceError);
  const { manualState, setManualState, presentation } = useShellBubble({
    chat,
    voice,
    surface,
  });
  const shareChat = useShareChatPanel(surface.screenShareMode);
  useExternalScreenActions({ surface });

  const conversation = useConversationLifecycle({
    chat,
    chatHistory,
    runTurn: surface.runTurn,
    voiceIsListening: voice.isListening,
    resetUtteranceGate: surface.resetUtteranceGate,
    setActiveView,
    liveFrames,
    authSession: auth.session,
  });

  const { runAutomationPrompt, askHelp } = useOneShotPrompts({
    authSession: auth.session,
    baseUrl: chat.baseUrl,
    model: chat.model,
    localModelId: models.selectedLocalModelId,
    cloudModelId: models.canUseRemoteModels ? models.selectedCloudModelId : undefined,
    routingMode: models.modelMode,
  });

  // Vive acá para que el cronograma siga corriendo en cualquier vista.
  const automationsApi = useAutomations(runAutomationPrompt);

  const inbox = useProactiveInbox({
    chat,
    runTurn: surface.runTurn,
    voiceIsListening: voice.isListening,
    summonVoice: surface.summonVoice,
    setActiveView,
    canExecuteProposal: (type) => Boolean(type && settings.proposalTypes[type]?.canExecute),
    openBot: (botId) => {
      bots.selectThread(botId);
      setActiveView("bots");
    },
  });

  // El traje avisa en el monitorcito (Ajustes → Proactividad → Notificaciones → «Optimizar la PC»).
  useTrajeAvisos({
    enabled: Boolean(settings.proposalTypes.pc?.enabled),
    canExecute: Boolean(settings.proposalTypes.pc?.canExecute),
    notify: inbox.notifyProactive,
  });

  // Las propuestas (repos, limpieza, disco, drivers) avisan igual, con el modo proactivo prendido
  // (Ajustes → Proactividad → Notificaciones): un escaneo fijo cada «tiempo de inactividad».
  usePropuestasAvisos({
    enabled: settings.proactiveEnabled,
    types: (Object.keys(settings.proposalTypes) as ProposalTypeId[]).filter((id) => settings.proposalTypes[id]?.enabled),
    canExecute: (type) => Boolean(settings.proposalTypes[type]?.canExecute),
    cadaMs: settings.proactiveInterval * 1000,
    quiet: () => isQuietTime(settings.profile.week, new Date()),
    notify: inbox.notifyProactive,
  });

  // El Observador mira por su cuenta cuando algo falla o la persona se traba (si está prendido).
  useObserverTriggers({ section: sectionName(activeView, brainTab), name: readIdentity().name, run: agentKernel.activeRun });

  // El disparo manual ("Probar un pensamiento") vivía en ProactiveSection,
  // que se quedó en SettingsPanel: el slide personal (Task 3) no la incluye.
  // El Cerebro (Task 4) lo aloja en la pestaña Modelos: acá sólo se pasa el
  // trigger para abajo.
  const triggerSpontaneousThought = useProactiveThoughts({
    settings,
    chat,
    voice,
    voiceMode: surface.voiceMode,
    manualState,
    setManualState,
    setPendingTasks: inbox.setPendingTasks,
    hasActiveNotification: inbox.hasActiveNotification,
    onNotify: inbox.notifyProactive,
  });

  useGlobalShortcutActions(surface);
  // En la app de escritorio, Alt+Z lo graba la pantallita: esta ventana está oculta y WebKitGTK
  // no le da el micrófono (ver `app/screenTalk.ts`).
  const talkRemote = useMemo(() => (hasDesktopScreenWindow() ? screenTalkRemote(tauriTalkBus()) : null), []);
  // Con la app al frente los avisos van a la campanita; atrás o minimizada, a la pantallita (16/12).
  const appAlFrente = useAppAlFrente();
  const externalScreenActive = isExternalScreenActive({
    screenShareMode: surface.screenShareMode,
    proactiveEnabled: settings.proactiveEnabled,
    hasActiveNotification: inbox.hasActiveNotification,
    appAlFrente,
    hayAvisoPc: inbox.proactiveNotifications.some((n) => n.type === "pc" || n.bot),
  });
  // Un bot que terminó o espera (cada uno se apaga en su ficha).
  useBotAvisos({
    bots: bots.bots,
    available: bots.available,
    openThread: appAlFrente && activeView === "bots" ? bots.activeThread : null,
    notify: inbox.notifyProactive,
  });
  useExternalScreenAvisos({
    avisos: externalScreenActive && !appAlFrente ? inbox.proactiveNotifications : [],
    onAct: (id) => {
      // «Revisar» sigue en el chat: la app viene al frente para que se vea.
      const aviso = inbox.proactiveNotifications.find((n) => n.id === id);
      if (aviso?.bot) void traerAppAlFrente();
      if (aviso?.propuesta && !(aviso.propuesta.type === "cleanup" && aviso.propuesta.executable)) void traerAppAlFrente();
      void inbox.handleActProactive(id);
    },
    onDismiss: inbox.handleDismissProactive,
    onDismissAll: inbox.handleDismissAllProactive,
    // «Responder» se contesta en la pantallita, que abre su caja (18/12): traer la app al frente no
    // anda en GNOME y la pantallita se iba al quedar sin avisos. Queda afuera hasta que la guarden.
    onOpen: (id) => {
      surface.setScreenShareMode(true);
      inbox.handleReplyOnScreen(id);
    },
  });
  // Una orden de arreglar lo que se ve (Alt+Z o la caja de la pantallita) la hace Daimon con las
  // manos, si están prendidas; si no, sigue al chat.
  const act = useScreenAction({ settings, liveFrames, enabled: externalScreenActive });
  usePushToTalk(
    voice,
    { ...surface, writtenReply: surface.screenShareMode && settings.companionReply === "text" },
    talkRemote,
    act,
  );

  useExternalScreenSignals({
    active: externalScreenActive,
    act,
    chat,
    conversation,
    presentation,
    liveFrames,
  });

  const sphereButton = (size: number) => (
    <VoiceSphereButton
      size={size}
      presentation={presentation}
      onClick={surface.handleVoiceToggle}
    />
  );

  const startCompanion = (reply: CompanionReply) => {
    setSettings((current) => ({ ...current, companionReply: reply }));
    setCompanionAsk(false);
    surface.setScreenShareMode(true);
  };

  // Guardarlo es directo, y corta lo mismo que la cruz de la pantallita y que Escape: la
  // pantalla y la voz. Antes sólo bajaba el modo y el micrófono quedaba abierto con Daimon
  // guardado. Sacarlo pregunta antes, donde hay pantallita (ver `companionToggle`).
  const toggleCompanion = () => {
    const action = companionToggle({ out: surface.screenShareMode, hasScreenWindow: hasDesktopScreenWindow() });
    if (action === "put-away") surface.handleCloseDaimonSurface();
    else if (action === "ask") setCompanionAsk(true);
    else surface.setScreenShareMode(true);
  };

  const gate = authGateScreen({
    checking: auth.checking,
    loginRequired: auth.config.required,
    hasSession: Boolean(auth.session),
  });
  if (gate) return <ShellAuthGate screen={gate} auth={auth} />;

  const sidebarProps = buildSidebarProps({
    // El ícono de la conversación en la lista: contestando o falló (Lucas, 8/11, como en Código).
    chatTurn: chat.phase === "error" ? "failed" : chat.phase === "idle" || chat.phase === "complete" ? null : "working",
    activeView,
    harband,
    health,
    hostCloud: host.cloud,
    chatRoute: host.online ? (host.policy?.mode ?? null) : null,
    chatModel: usedChatModel(models),
    voiceProfile: voice.activeProfile,
    pwa,
    inbox,
    conversation,
    chatHistory,
    agentKernel,
    auth,
    editorTheme,
    editorWorkspace,
    onEditorWorkspaceChange: setEditorWorkspace,
    setSettings,
    bots,
    companion: {
      active: surface.screenShareMode,
      onToggle: toggleCompanion,
    },
  });

  return (
    // h-full (no min-h): la app queda clavada al viewport y cada panel
    // scrollea por su cuenta — el contenido nunca empuja la página.
    <AnswerVoiceContext.Provider value={answerVoice}>
      <main className="relative flex h-full w-full overflow-hidden bg-surface text-ink">
        <DesktopOnly>
          <ShellSidebar
            {...sidebarProps}
            onSelectView={handleSelectView}
            collapsed={sidebarCollapsed}
            onToggleCollapsed={toggleSidebar}
            chromeInTitleBar={chromeInTitleBar}
          />
        </DesktopOnly>
        <TitleBarPortal>
          <TitleBarControls
            activeView={activeView}
            sidebarCollapsed={sidebarCollapsed}
            onToggleSidebar={toggleSidebar}
            onSelectView={handleSelectView}
            onNewChat={conversation.handleNewChat}
            onFontScale={(step) =>
              setSettings((current) => ({
                ...current,
                fontScale: step === 0 ? DEFAULT_FONT_SCALE : stepFontScale(current.fontScale, step),
              }))
            }
            onNewSession={() => sidebarProps.onNewAgentSession?.()}
            editorTheme={sidebarProps.editorTheme}
            onToggleTheme={sidebarProps.onToggleTheme}
          />
        </TitleBarPortal>
        <DesktopOnly>
          <TitleBarEndPortal>
            <AvisosCampana
              avisos={inbox.proactiveNotifications}
              onAct={(id) => void inbox.handleActProactive(id)}
              onDismiss={inbox.handleDismissProactive}
              onOpen={inbox.handleOpenProactive}
            />
          </TitleBarEndPortal>
        </DesktopOnly>

        <ShellMobileDrawer
          open={chrome.drawerOpen}
          sidebarProps={sidebarProps}
          onSelectView={handleSelectView}
          onNewChat={conversation.handleNewChat}
          onClose={chrome.closeDrawer}
        />

        <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex items-center gap-2 px-3 pt-3 md:hidden">
            <button
              type="button"
              onClick={chrome.openDrawer}
              aria-label="Abrir menú"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-ink-soft transition hover:bg-edge"
            >
              <IconMenu2 size={20} stroke={1.75} />
            </button>
          </div>

          <ShellViews
            activeView={activeView}
            setActiveView={setActiveView}
            handleSelectView={handleSelectView}
            settings={settings}
            setSettings={setSettings}
            editorTheme={editorTheme}
            chat={chat}
            voice={voice}
            health={health}
            harband={harband}
            automationsApi={automationsApi}
            agentKernel={agentKernel}
            bots={bots}
            editorWorkspace={editorWorkspace}
            onEditorWorkspaceChange={setEditorWorkspace}
            models={models}
            host={host}
            surface={surface}
            conversation={conversation}
            inbox={inbox}
            presentation={presentation}
            visibleStreamingReply={visibleStreamingReply({
              streamingReply: chat.streamingReply,
              voiceMode: surface.voiceMode,
              liveReplyReleased: surface.liveReplyReleased,
            })}
            sphereButton={sphereButton}
            onToggleCompanion={toggleCompanion}
            onOpenShareChat={shareChat.openPanel}
            onConnect={(id) => {
              // Los complementos viven en Kernel: el + del editor lleva ahí, marcado.
              chrome.openConnector(id);
              setBrainTab("connectors");
              handleSelectView("kernel");
            }}
            connectorFocus={chrome.connectorFocus}
          />
        </div>

        <ScreenShareChatComposer
          open={shareChat.open}
          onClose={shareChat.closePanel}
          onSend={conversation.handleSendMessage}
          onObserve={surface.handleCaptureScreen}
          onDictate={surface.handleDictate}
        />


        <PersonalSettingsSheet
          // El primer arranque es el recorrido de Ajustes, guiado (etapa 4): reemplaza al asistente viejo.
          open={chrome.settingsOpen || !settings.identityOnboarded}
          guided={
            settings.identityOnboarded
              ? undefined
              : {
                  onFinish: (thinks) => {
                    setSettings((current) => ({ ...current, identityOnboarded: true }));
                    // Queda elegido desde ya: al poner la clave contesta la nube, y con «En mi PC» no sale nada.
                    if (thinks) void host.setMode(thinks === "cloud" ? "cloud_always" : "local_only");
                    // La nube necesita una clave: se pone en Cerebro → Modelos.
                    if (thinks === "cloud") {
                      setBrainTab("models");
                      setActiveView("kernel");
                    }
                  },
                }
          }
          account={auth}
          settings={settings}
          onUpdateSettings={setSettings}
          uiHue={uiHue}
          onUiHueChange={setUiHue}
          voiceId={voice.activeProfile.id}
          voiceLabel={voice.activeProfile.label}
          onPreviewVoice={() => {
            void voice.speak("Hola, soy tu daimon. Así suena mi voz.");
          }}
          onPregenerate={(text) => {
            void voice.enqueueSpeak(text);
          }}
          onClose={chrome.closeSettings}
          interview={{
            speak: (text) => void voice.enqueueSpeak(text),
            listening: voice,
            localModel: models.selectedLocalModelId ?? null,
          }}
          proactive={{
            pendingTasks: inbox.pendingTasks,
            onAcceptTask: inbox.handleAcceptTask,
            onCompleteTask: inbox.handleCompleteTask,
            onClearTasks: inbox.handleClearTasks,
            onTrigger: (type) => void triggerSpontaneousThought(type),
          }}
        />

        <NoticeHost />
        <DaimonHelp
          corner={settings.helpCorner ?? "bottom-right"}
          section={sectionName(activeView, brainTab)}
          ask={askHelp}
        />
        <CompanionStartModal
          open={companionAsk}
          name={EYE_STYLE_LABELS[settings.eyeStyle ?? DEFAULT_EYE_STYLE]}
          reply={settings.companionReply ?? DEFAULT_COMPANION_REPLY}
          onStart={startCompanion}
          onClose={() => setCompanionAsk(false)}
        />
        <DaimonObserver
          corner={settings.helpCorner ?? "bottom-right"}
          section={sectionName(activeView, brainTab)}
          name={readIdentity().name}
        />
      </main>
    </AnswerVoiceContext.Provider>
  );
}

/** El modelo del chat tal como se lee en «En uso»: el de la nube por su nombre, el local como Daimon-O. */
function usedChatModel(models: ReturnType<typeof useModelSelection>): UsedModel | null {
  const id = models.activeModelId;
  if (!id) return null;
  const cloud = models.modelMode === "cloud";
  if (!cloud) {
    const local = servedLocalModel(id);
    return { label: local.name, cloud, brand: local.brand };
  }
  const model = models.chatModels.find((item) => item.id === id);
  return { label: model?.label ?? id, cloud, brand: model?.brand };
}
