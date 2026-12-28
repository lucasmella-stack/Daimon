import { useMemo, type CSSProperties } from 'react';
import { IconPlus, IconDownload, IconLayoutSidebar, IconFolderCode, IconSun, IconMoon } from '@tabler/icons-react';
import type { AgentRunSummary, AgentSessionSummary, Conversation, ConversationColorId, ConversationIconId } from '@daimon/core';

import { useSplitPane } from '../hooks/useSplitPane.js';
import { isSurfaceEnabled } from '../app/productProfile.js';
import type { AuthUser } from '../app/auth.js';
import type { PendingTask } from '../app/settingsTypes';
import type { HarbandStatus } from '../harband/types.js';
import type { HealthState } from '../hooks/useHealth.js';
import type { EscalationMode, HostCloudStatus } from '../hooks/useHost.js';
import type { PwaApi } from '../hooks/usePwa.js';
import { HarbandIcon } from './HarbandIcon.js';
import { ChatHistoryList, type ConversationTurn } from './chat/ChatHistoryList.js';
import {
  openProjectChat,
  removeProjectConversation,
  useProjectConversations,
} from '../app/projectConversations';
import { argosColorOf, toggleArgos, useArgos } from '../app/argos.js';
import { AgentSessionsRail, type AgentSessionFlags } from './editor/AgentSessionsRail.js';
import { groupSessionsByRepo } from '../app/shell/repoTree.js';
import { sessionRunStates } from '../app/sessionStatus';
import { isListedAsPinned, pinnedSessions } from '../app/sessionOrder';
import { ReportButton } from './report/ReportButton.js';
import { NavItem, ProfileMenu, RailDivider } from './shell/SidebarPrimitives.js';
import { CompanionNavItem } from './shell/CompanionNavItem.js';
import { foldClass, RAIL_WIDTH_TRANSITION } from './shell/rail.js';
import { Segmented } from './ui/Segmented.js';
import { useDControlConnected } from '../app/dControlConnected.js';
import { activeSectionOf, BRAIN_VIEWS, CODE_VIEWS, sectionOptions as buildSectionOptions } from './shell/sections.js';
import { useSidebarCollapsed } from './shell/sidebarCollapsed.js';
import { UpdateButton } from './shell/UpdateButton.js';
import { StretchLabel } from './shell/StretchLabel.js';
import { BrainNav } from './kernel/BrainNav.js';
import { KernelSidebarStatus } from './kernel/KernelSidebarStatus.js';
import { useInstallRoot } from '../hooks/useInstallRoot.js';
import { useDesktopOpeners } from '../app/desktopOpeners';
import { notify } from '../app/notify';
import { openerActions } from './editor/sessionMenu';
import { BrandMark } from './BrandMark';
import { BotsSidebarSection } from './bots/BotsSidebarSection';
import type { UsedModel } from './kernel/KernelSidebarStatus';
import type { VoiceProfile } from '../voice/index.js';
import type { Bot, BotsListing } from '../app/botsApi';

export { ShellMobileNav } from './shell/ShellMobileNav.js';

export type ShellView =
  | 'chat'
  | 'bots'
  | 'projects'
  | 'memory'
  | 'editor'
  | 'radar'
  | 'house'
  | 'harband'
  | 'servers'
  | 'settings'
  | 'kernel'
  | 'router'
  | 'automations'
  | 'customize';


export interface ShellSidebarProps {
  activeView: ShellView;
  harband: HarbandStatus;
  /** Servicios locales: los paneles de abajo de la pestaña Cerebro. */
  health: HealthState;
  /** La nube activa del host, para el panel "Conectado" de la pestaña Cerebro. */
  hostCloud: HostCloudStatus | null;
  chatRoute: EscalationMode | null;
  /** El modelo elegido en el chat, para «En uso». */
  chatModel?: UsedModel | null;
  voiceProfile?: VoiceProfile | null;
  pwa: PwaApi;
  pendingTasks?: PendingTask[];
  onSelectView: (view: ShellView) => void;
  onNewChat: () => void;
  /** El acompañante: Daimon afuera, en la pantallita flotante. */
  companionActive?: boolean;
  onToggleCompanion?: () => void;
  /** Los bots del host. Sin esto la barra no dibuja ni el botón ni la sección. */
  bots?: {
    list: Bot[];
    archived: Bot[];
    /** El creador de bots (Mr. Bot Boss): encabeza la lista. `null` mientras carga. */
    creator: BotsListing['creator'] | null;
    activeThread: string;
    onSelectThread: (threadId: string) => void;
    onArchive?: (botId: string) => Promise<void>;
    onRestore?: (botId: string) => Promise<void>;
    /** Borra un bot para siempre; devuelve el motivo si no se pudo. */
    onDelete?: (botId: string) => Promise<string | null>;
  };
  agentSessions?: AgentSessionSummary[];
  activeAgentSessionId?: string | null;
  agentBusy?: boolean;
  /** Las corridas de Código: de la última de cada sesión sale el ícono de adelante de su título. */
  agentRuns?: AgentRunSummary[];
  onSelectAgentSession?: (id: string) => void;
  onNewAgentSession?: (workspace?: string) => void;
  /** Proyecto abierto en el editor: encabeza la lista de repositorios. */
  editorWorkspace?: string;
  /** Session rail actions (menu "⋮"). Rejections are shown under the row. */
  onRenameAgentSession?: (id: string, title: string) => void | Promise<unknown>;
  onSetAgentSessionFlags?: (id: string, flags: AgentSessionFlags & { order?: number }) => void | Promise<unknown>;
  /** Abre una sesión en una columna al lado de la activa. */
  onOpenAgentSessionSplit?: (id: string) => void;
  /** Las sesiones abiertas en columnas al lado de la activa. */
  sideAgentSessionIds?: string[];
  onDeleteAgentSession?: (id: string) => void | Promise<unknown>;
  onAcceptTask?: (taskId: string) => void;
  /** Chat history integration */
  conversations: Conversation[];
  activeConversationId: string | null;
  /** La conversación que está contestando o cuyo último turno falló: su ícono va a la derecha. */
  conversationTurn?: ConversationTurn | null;
  onSelectConversation: (id: string) => void;
  onDeleteConversation: (id: string) => void;
  onTogglePinConversation: (id: string) => void;
  onRenameConversation: (id: string, title: string) => void;
  onUpdateConversationAppearance: (
    id: string,
    appearance: { icon?: ConversationIconId; color?: ConversationColorId },
  ) => void;
  authUser: AuthUser | null;
  onSignOut: () => void;
  /** Current UI theme + toggle, shown as an icon next to the wordmark. */
  /** Only light/dark matter here (sun/moon icon); callers pass `surfaceTheme(theme)`. */
  editorTheme?: 'light' | 'dark';
  onToggleTheme?: () => void;
  /** In the mobile drawer the sidebar is always full-width, so never collapse. */
  forceExpanded?: boolean;
  /**
   * Plegado controlado desde afuera (5/11/2026): en la app de escritorio el botón de plegar vive
   * en la barra de la ventana. Sin esto la barra guarda su propio estado.
   */
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  /**
   * La marca, las secciones y el botón de plegar están en la barra de la ventana: el costado no
   * los repite y, plegado, no ocupa nada. Sin esto queda el riel de íconos.
   */
  chromeInTitleBar?: boolean;
}

export function ShellSidebar({
  activeView,
  harband,
  health,
  hostCloud,
  chatRoute,
  chatModel = null,
  voiceProfile = null,
  pwa,
  onSelectView,
  onNewChat,
  companionActive = false,
  onToggleCompanion,
  bots,
  agentSessions = [],
  activeAgentSessionId = null,
  agentBusy = false,
  agentRuns,
  onSelectAgentSession,
  onNewAgentSession,
  editorWorkspace = '',
  onRenameAgentSession,
  onSetAgentSessionFlags,
  onOpenAgentSessionSplit,
  sideAgentSessionIds = [],
  onDeleteAgentSession,
  conversations,
  activeConversationId,
  conversationTurn = null,
  onSelectConversation,
  onDeleteConversation,
  onTogglePinConversation,
  onRenameConversation,
  onUpdateConversationAppearance,
  authUser,
  onSignOut,
  editorTheme,
  onToggleTheme,
  forceExpanded = false,
  collapsed: collapsedProp,
  onToggleCollapsed,
  chromeInTitleBar = false,
}: ShellSidebarProps) {
  const projectsEnabled = isSurfaceEnabled('projects');
  const projectChats = useProjectConversations(projectsEnabled);
  // El mismo estado que lee la barra de arriba del editor (`SidebarRestore`), así se abre desde ahí.
  const [ownCollapsed, toggleOwnCollapsed] = useSidebarCollapsed();
  const collapsed = forceExpanded ? false : (collapsedProp ?? ownCollapsed);
  // En el navegador (sin barra de la ventana), plegada en Código se esconde entera, como en
  // Claude Code: su botón y su `+` pasan a la barra de arriba del editor. En las otras
  // secciones queda el riel. En la app de escritorio plegada ya no está (ver más abajo).
  const hiddenInCode = collapsed && CODE_VIEWS.includes(activeView);
  // Ancho arrastrable desde el borde derecho, como la barra de VS Code. Se
  // guarda por máquina; plegada sigue siendo la franja fija de íconos.
  const width = useSplitPane({ storageKey: 'daimon.sidebar.width', defaultSize: 320, min: 240, max: 560 });
  // Un worktree de una ejecución no es un repositorio: se agrupa bajo el suyo.
  // La raíz sale del host: sin ella, la ruta absoluta del checkout se veía
  // como un repositorio aparte ("daimon" y "daimon-main" a la vez).
  const installRoot = useInstallRoot();
  // "Nueva ventana" y "Abrir en…" del menú de cada sesión: sólo en la app de escritorio.
  const desktopOpeners = useDesktopOpeners();
  // Las del modo Argos van primero, juntas aunque sean de distintos proyectos y en el orden de sus
  // pestañas: así se ve qué hay adentro. Después las fijadas y los
  // repos. Cada sesión, en un solo lugar.
  const argos = useArgos();
  const argosIds = argos.on ? argos.tabs.map((tab) => tab.id) : [];
  const argosSessions = argosIds.flatMap((id) => agentSessions.find((session) => session.id === id && !session.archived) ?? []);
  const outside = (session: AgentSessionSummary) => !argosSessions.includes(session);
  const grouping = { installRoot, mainRepoName: 'daimon', editorWorkspace };
  const pinnedAgentSessions = pinnedSessions(agentSessions).filter(outside);
  const repos = groupSessionsByRepo(agentSessions.filter((session) => !isListedAsPinned(session)), grouping);
  const argosRepos = new Map(
    groupSessionsByRepo(argosSessions, grouping).flatMap((repo) => repo.sessions.map((session) => [session.id, repo.name] as const)),
  );
  const argosMarks = new Map(argosSessions.map(({ id }) => [id, { color: argosColorOf(argos, id), repo: argosRepos.get(id) }]));

  // Lo mismo para "Fijadas" y para cada repo: una sola copia de las acciones del rail.
  const runStates = useMemo(() => sessionRunStates(agentRuns ?? []), [agentRuns]);
  const railActions = {
    argosIds,
    onToggleArgos: (id: string) =>
      toggleArgos(id, () => {
        onSelectAgentSession?.(id);
        onSelectView('editor');
      }),
    activeId: activeAgentSessionId,
    busy: agentBusy,
    states: runStates,
    onSelect: (id: string) => {
      onSelectAgentSession?.(id);
      onSelectView('editor');
    },
    onRename: onRenameAgentSession,
    onSetFlags: onSetAgentSessionFlags,
    onOpenSplit: onOpenAgentSessionSplit,
    sideIds: sideAgentSessionIds,
    openers: (session: AgentSessionSummary) =>
      openerActions(session, desktopOpeners, installRoot, (message) => notify(message, 'error')),
    onDelete: onDeleteAgentSession,
  };

  // Los modos de trabajo son pestañas: qué superficie está activa y las
  // opciones habilitadas. `Segmented` mueve el indicador como una sola forma.
  const activeSection = activeSectionOf(activeView);
  const sectionOptions = buildSectionOptions(19, useDControlConnected());

  const toggleCollapsed = onToggleCollapsed ?? toggleOwnCollapsed;

  // Con la barra de la ventana, plegado es no estar: el contenido usa todo el ancho.
  if (chromeInTitleBar && collapsed) return null;

  return (
    <aside
      // El ancho guardado, pero nunca más de un cuarto de la ventana (arrastrada a
      // 460 px en la pantalla grande, al achicar la ventana se comía el lugar de las sesiones).
      style={{ '--sidebar-w': `min(${width.size}px, max(240px, 25vw))` } as CSSProperties}
      // Lo que no marca `data-rail-follow` ya está en su ancho final mientras
      // la barra se abre o se cierra (min-w / max-w), y el borde lo destapa o
      // lo tapa: el texto nunca se re-acomoda a mitad del pliegue. La marca sí
      // sigue al borde, para que el botón de plegar viaje con él.
      className={`@container/sidebar relative flex h-full w-full flex-col overflow-x-clip border-r border-divider bg-surface-raised py-3 text-ink-soft ${
        width.isDragging ? '' : RAIL_WIDTH_TRANSITION
      } ${
        collapsed
          ? hiddenInCode
            ? 'md:invisible md:w-0 md:border-r-0'
            : 'md:w-14'
          : 'md:w-(--sidebar-w) md:[&>*:not([data-rail-follow])]:min-w-(--sidebar-w)'
      }`}
    >
      {!collapsed && !forceExpanded && (
        <div
          data-rail-follow
          role="separator"
          aria-orientation="vertical"
          aria-label="Cambiar el ancho de la barra"
          onPointerDown={(e) => width.startDrag(e)}
          className={`absolute inset-y-0 right-0 z-20 hidden w-1.5 cursor-col-resize md:block ${
            width.isDragging ? 'bg-edge' : 'hover:bg-edge/60'
          }`}
        />
      )}
      {/* En la app de escritorio la marca y el botón de plegar están en la barra de la ventana. */}
      {!chromeInTitleBar && (
        <>
      {/* Marca + botón de plegar, como el *Sidebar collapse* de bencho.dev: al
          plegar, la marca se apaga y se encoge a cero, y el botón —que vive a
          la derecha— viaja con el borde hasta quedar centrado en el riel. */}
      <div data-rail-follow className="flex items-center px-2">
        <div
          aria-hidden={collapsed || undefined}
          className={`flex h-9 min-w-0 flex-1 items-center gap-2 overflow-hidden ${foldClass(collapsed)}`}
        >
          {/* El margen va en el logo y no en el grupo: el relleno del grupo no
              se encoge y corría el botón de plegar fuera del centro del riel. */}
          <BrandMark
            className="ml-1 h-9 w-auto shrink-0 [filter:drop-shadow(0_2px_6px_rgba(0,0,0,0.25))]"
          />
          <span
            aria-label="Daimon"
            className="shrink-0 font-display text-xl font-bold tracking-tight text-(--color-brand)"
          >
            Daimon
          </span>
          {onToggleTheme && (
            <button
              type="button"
              onClick={onToggleTheme}
              tabIndex={collapsed ? -1 : undefined}
              aria-label={editorTheme === 'light' ? 'Modo oscuro' : 'Modo claro'}
              title={editorTheme === 'light' ? 'Modo oscuro' : 'Modo claro'}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ink-faint transition hover:bg-field hover:text-ink-soft"
            >
              {editorTheme !== 'light' ? <IconSun size={16} stroke={1.75} /> : <IconMoon size={16} stroke={1.75} />}
            </button>
          )}
        </div>
        {!forceExpanded && (
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label={collapsed ? 'Expandir panel' : 'Minimizar panel'}
            title={collapsed ? 'Expandir panel' : 'Minimizar panel'}
            className="flex h-9 w-10 shrink-0 items-center justify-center rounded-lg text-ink-faint transition hover:bg-field hover:text-ink-soft"
          >
            <IconLayoutSidebar size={18} stroke={1.75} />
          </button>
        )}
      </div>
      <RailDivider collapsed={collapsed} />
        </>
      )}

      {/* Los modos de trabajo como pestañas: `Segmented` es la pieza única para
          selectores segmentados y pestañas, acá en vertical cuando la barra
          está plegada. */}
      {/* En el riel las pestañas se apilan ya en su columna: una caja ancha
          encogiéndose con el borde se veía torpe. */}
      <div className={collapsed ? 'max-w-14 px-2' : 'px-2'}>
        <Segmented
          aria-label="Secciones"
          variant="tabs"
          size="sm"
          orientation={collapsed ? 'vertical' : 'horizontal'}
          value={(activeSection ?? '__none') as ShellView}
          onChange={(view) => onSelectView(view)}
          // «Chat» estando en Proyectos, Bots o la memoria vuelve a la charla.
          onReselect={(view) => {
            if (view === 'chat' && activeView !== 'chat') onSelectView('chat');
          }}
          options={sectionOptions.map((option) => ({
            ...option,
            label: collapsed ? '' : <StretchLabel text={option['aria-label'] ?? ''} collapsed={false} />,
          }))}
          className="w-full"
        />
      </div>
      <RailDivider collapsed={collapsed} />

      {/* La zona media scrollea sola; marca, tabs y footer quedan estáticos. */}
      <div className="flex-1 min-h-0 overflow-x-hidden overflow-y-auto">
      {BRAIN_VIEWS.includes(activeView) ? (
        // La navegación arriba y, pegados al fondo, los paneles en vivo. Van
        // dentro de la zona que scrollea: si la ventana es baja, bajan con el
        // resto en vez de aplastar la navegación. Plegada no hay lugar: no se
        // montan (y así tampoco consultan al host).
        <div className="flex min-h-full flex-col">
          <BrainNav collapsed={collapsed} activeView={activeView} onSelectView={onSelectView} />
          {!collapsed && <KernelSidebarStatus health={health} cloud={hostCloud} chatRoute={chatRoute} chatModel={chatModel} voiceProfile={voiceProfile} harband={harband} />}
        </div>
      ) : CODE_VIEWS.includes(activeView) ? (
        <>
          {/* Modo código: una acción para abrir
              sesión y, debajo, los repositorios con sus sesiones. Sin más
              entradas fijas: lo que importa acá es en qué estás trabajando. */}
          <div className="px-2">
            {/* Igual que el «Crear» del chat: sin recuadro de seleccionado. Abre una
                sesión nueva, no sólo la vista: estando ya en Código no hacía nada (5/11). */}
            <NavItem
              collapsed={collapsed}
              icon={<IconPlus size={18} stroke={1.75} />}
              label="Crear"
              onClick={() => {
                onNewAgentSession?.();
                onSelectView('editor');
              }}
            />
          </div>
          {!collapsed && onSelectAgentSession && onNewAgentSession && (
            <div className="mt-4 min-h-0 flex-1 overflow-y-auto px-1 pb-2">
              {argosSessions.length > 0 && (
                <div className="mb-2 border-b border-divider pb-1">
                  <AgentSessionsRail title="Modo Argos" collapsible sessions={argosSessions} marks={argosMarks} {...railActions} />
                </div>
              )}
              {pinnedAgentSessions.length > 0 && (
                <div className="mb-1">
                  <AgentSessionsRail title="Fijadas" collapsible sessions={pinnedAgentSessions} above={argosSessions.filter(isListedAsPinned)} {...railActions} />
                </div>
              )}
              {repos.map((repo) => (
                <div key={repo.workspace} className="mb-1">
                  <AgentSessionsRail
                    title={repo.name}
                    collapsible
                    sessions={[...repo.sessions.filter(outside), ...repo.archived]}
                    above={repo.sessions.filter((session) => !outside(session))}
                    onNew={() => {
                      onNewAgentSession(repo.workspace);
                      onSelectView('editor');
                    }}
                    {...railActions}
                  />
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="px-2 space-y-0.5">
            <NavItem
              collapsed={collapsed}
              icon={<IconPlus size={18} stroke={1.75} />}
              label="Crear"
              onClick={onNewChat}
            />
            {onToggleCompanion && (
              <CompanionNavItem collapsed={collapsed} active={companionActive} onClick={onToggleCompanion} />
            )}
            {isSurfaceEnabled('projects') && (
              <NavItem
                collapsed={collapsed}
                icon={<IconFolderCode size={18} stroke={1.75} />}
                label="Proyectos"
                active={activeView === 'projects'}
                onClick={() => onSelectView('projects')}
              />
            )}
            {/* Router se removió del sidebar: el ruteo procedural corre autónomo
                en host-rs, no necesita una vista de usuario. */}
            {isSurfaceEnabled('harband') && (
              <NavItem
                collapsed={collapsed}
                icon={
                  <HarbandIcon
                    className={collapsed ? 'h-5 w-8' : 'h-7 w-11'}
                    tone="solid"
                  />
                }
                label={harband.label}
                active={activeView === 'harband'}
                onClick={() => onSelectView('harband')}
              />
            )}
          </div>

          {/* Los bots, en su sección: entre Proyectos y Recientes. */}
          {bots && (
            <>
              <RailDivider collapsed={collapsed} />
              <div className={collapsed ? 'px-1' : 'px-0'}>
                <BotsSidebarSection
                  bots={bots.list}
                  archived={bots.archived}
                  creatorName={bots.creator?.name}
                  activeThread={activeView === 'bots' ? bots.activeThread : null}
                  collapsed={collapsed}
                  onSelect={(threadId) => {
                    bots.onSelectThread(threadId);
                    onSelectView('bots');
                  }}
                  onArchive={bots.onArchive}
                  onRestore={bots.onRestore}
                  onDelete={bots.onDelete}
                />
              </div>
            </>
          )}

          {/* Chat history list */}
          <RailDivider collapsed={collapsed} />
          <div className={collapsed ? 'px-1' : 'px-0'}>
            <ChatHistoryList
              conversations={conversations}
              // La charla abierta se marca sólo si es lo que se está mirando: en un bot o en Proyectos quedaban dos filas elegidas.
              activeConversationId={activeView === 'chat' ? activeConversationId : null}
              conversationTurn={conversationTurn}
              collapsed={collapsed}
              onSelect={onSelectConversation}
              onDelete={onDeleteConversation}
              onTogglePin={onTogglePinConversation}
              onRename={onRenameConversation}
              onUpdateAppearance={onUpdateConversationAppearance}
              projectChats={projectsEnabled ? {
                chats: projectChats.conversations,
                activeId: activeView === 'projects' ? projectChats.open?.conversationId ?? null : null,
                onSelect: (chat) => {
                  openProjectChat(chat.project_id, chat.id);
                  onSelectView('projects');
                },
                onDelete: (chat) => void removeProjectConversation(chat.project_id, chat.id),
              } : undefined}
            />
          </div>

        </>
      )}
      </div>

      <div className="shrink-0 px-2 pt-2 space-y-0.5">
        {pwa.installable && (
          <NavItem
            collapsed={collapsed}
            icon={<IconDownload size={18} stroke={1.75} />}
            label="Instalar app"
            onClick={() => void pwa.promptInstall()}
          />
        )}
        <UpdateButton collapsed={collapsed} />
        {/* Plegada, la llavecita va arriba del perfil: en una fila no entran los dos. */}
        <div className={collapsed ? 'flex flex-col-reverse items-center' : 'flex items-center gap-0.5'}>
          <div className={collapsed ? 'w-full' : 'min-w-0 flex-1'}>
            <ProfileMenu
              collapsed={collapsed}
              settingsActive={activeView === 'settings'}
              onOpenSettings={() => onSelectView('settings')}
              user={authUser}
              onSignOut={onSignOut}
            />
          </div>
          <ReportButton />
        </div>
      </div>
    </aside>
  );
}
