import { useEffect } from 'react';

import { useDesktopOpeners } from '../../app/desktopOpeners';
import { notify } from '../../app/notify';
import { acceptsPrevious, readRunMode, runModeFor } from '../../app/runMode';
import { earlierRunsOf } from '../../app/earlierRuns';
import { useAgentKernel } from '../../hooks/useAgentKernel';
import { useDaimonSettings } from '../../hooks/useDaimonSettings';
import { useHost } from '../../hooks/useHost';
import { useInstallRoot } from '../../hooks/useInstallRoot';
import { useModelSelection } from '../../hooks/useModelSelection';
import { useShellAppearance } from '../../hooks/useShellAppearance';
import { EditorPanel } from '../EditorPanel';
import { NoticeHost } from '../ui/NoticeHost';
import { openerActions } from './sessionMenu';
import { messageOf } from '../../app/errorText';

/**
 * La ventana de una sesión ("Nueva ventana" en el menú de la sesión): sólo ese
 * chat, con su barra, su conversación y sus paneles. No monta `App`: la voz, las
 * automatizaciones y los pensamientos espontáneos corren una sola vez, en la
 * principal. Sin Navegador: el webview nativo se pega a la ventana principal.
 */
export function SessionWindow({ sessionId }: { sessionId: string }) {
  const [settings, setSettings] = useDaimonSettings();
  const { editorTheme } = useShellAppearance(settings, setSettings);
  const host = useHost();
  const models = useModelSelection({ settings, setSettings, host });
  const kernel = useAgentKernel({ sessionId });
  const installRoot = useInstallRoot();
  const openers = useDesktopOpeners();

  const session = kernel.sessions.find((item) => item.id === kernel.activeSessionId) ?? null;
  useEffect(() => {
    document.title = session?.title ? `${session.title} · Daimon` : 'Daimon';
  }, [session?.title]);
  // Un pedido nuevo pasa la ventana a la sesión que crea. La URL dice cuál muestra:
  // la app de escritorio la mira para no abrir dos ventanas de la misma sesión.
  const activeId = kernel.activeSessionId;
  useEffect(() => {
    if (!activeId) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('session') === activeId) return;
    params.set('window', 'session');
    params.set('session', activeId);
    window.history.replaceState(null, '', `${window.location.pathname}?${params.toString()}`);
  }, [activeId]);

  const followsAnswer = Boolean(activeId && kernel.runs.some((run) => run.sessionId === activeId));

  const report = (action: Promise<unknown>) => {
    action.catch((cause: unknown) => notify(messageOf(cause), 'error'));
  };

  return (
    <main className="relative flex h-full w-full overflow-hidden bg-surface text-ink">
      {kernel.activeSessionId === null ? (
        <p className="m-auto text-sm text-ink-muted">Esta sesión ya no existe.</p>
      ) : (
        <EditorPanel
          theme={editorTheme}
          models={models.chatModels}
          modelId={models.activeModelId}
          onSelectModel={models.handleSelectModel}
          selectedLocalModelId={models.selectedLocalModelId}
          selectedCloudModelId={models.selectedCloudModelId}
          onSelectLocalModel={models.handleSelectLocalModel}
          onSelectCloudModel={models.handleSelectCloudModel}
          modelMode={models.modelMode}
          onModeChange={models.handleModeChange}
          remoteReady={models.canUseRemoteModels}
          cloudStatusText={models.cloudStatusText}
          runs={kernel.runs}
          onStartTeam={(text, workspace, attachmentIds, choice) =>
            kernel
              .startCodingTeam(text, workspace, attachmentIds, choice, runModeFor(text, readRunMode(), followsAnswer), {
                sessionId: kernel.activeSessionId,
                accepts: acceptsPrevious(text, followsAnswer),
              })
              .then(() => undefined)
          }
          onAgentCommand={kernel.runCommand}
          activeRun={kernel.activeRun}
          earlierRuns={earlierRunsOf(kernel.runs, kernel.activeSessionId, kernel.activeRun?.id)}
          pendingApprovals={kernel.pendingApprovals}
          runNotice={kernel.runNotice}
          artifacts={kernel.artifacts}
          runTasks={kernel.runTasks}
          onDiffReviewed={kernel.markDiffReviewed}
          reviewedChecksum={kernel.reviewedChecksumFor(kernel.activeRun?.id ?? null)}
          activeSessionId={kernel.activeSessionId}
          sessionTitle={session?.title ?? null}
          activeSession={session}
          rememberWorkspace={false}
          sessionActions={
            session
              ? {
                  onRename: (title) => report(kernel.renameSession(session.id, title)),
                  onSetFlags: (flags) => report(kernel.setSessionFlags(session.id, flags)),
                  onDelete: () => report(kernel.deleteSession(session.id)),
                  // El orden es de la lista, que vive en la ventana principal.
                  onMove: () => {},
                  canMoveUp: false,
                  canMoveDown: false,
                  openIn: openerActions(session, openers, installRoot, (message) => notify(message, 'error')).openIn,
                }
              : undefined
          }
          hiddenPanes={['browser']}
        />
      )}
      <NoticeHost />
    </main>
  );
}
