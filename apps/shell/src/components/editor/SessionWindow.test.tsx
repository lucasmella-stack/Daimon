// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const kernel = vi.hoisted(() => ({
  options: undefined as unknown,
  api: {} as Record<string, unknown>,
}));
const panel = vi.hoisted(() => ({ props: undefined as undefined | Record<string, unknown> }));

vi.mock('../../hooks/useAgentKernel', () => ({
  useAgentKernel: (options: unknown) => {
    kernel.options = options;
    return kernel.api;
  },
}));
vi.mock('../../hooks/useDaimonSettings', () => ({ useDaimonSettings: () => [{}, vi.fn()] }));
vi.mock('../../hooks/useShellAppearance', () => ({ useShellAppearance: () => ({ editorTheme: 'daimon' }) }));
vi.mock('../../hooks/useHost', () => ({ useHost: () => ({}) }));
vi.mock('../../hooks/useModelSelection', () => ({
  useModelSelection: () => ({ chatModels: [], activeModelId: 'm', handleSelectModel: vi.fn(), modelMode: 'auto', handleModeChange: vi.fn() }),
}));
vi.mock('../../hooks/useInstallRoot', () => ({ useInstallRoot: () => '/home/ana/daimon' }));
vi.mock('../../app/desktopOpeners', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../app/desktopOpeners')>()),
  useDesktopOpeners: () => null,
}));
vi.mock('../EditorPanel', () => ({
  EditorPanel: (props: Record<string, unknown>) => {
    panel.props = props;
    return <div data-testid="chat">{String(props.sessionTitle)}</div>;
  },
}));

import { SessionWindow } from './SessionWindow';

const session = { id: 'ses_1', title: 'Qué hace suma', workspace: '', surface: 'editor', createdAt: 0, updatedAt: 0 };

function kernelWith(extra: Record<string, unknown>) {
  kernel.api = {
    sessions: [session],
    runs: [],
    activeSessionId: 'ses_1',
    activeRun: null,
    phaseLabel: '',
    pendingApprovals: [],
    runNotice: null,
    artifacts: [],
    runTasks: [],
    startCodingTeam: vi.fn(),
    runCommand: vi.fn(),
    markDiffReviewed: vi.fn(),
    reviewedChecksumFor: () => null,
    renameSession: vi.fn(),
    setSessionFlags: vi.fn(),
    deleteSession: vi.fn(),
    ...extra,
  };
}

afterEach(cleanup);

describe('SessionWindow', () => {
  it('es sólo el chat de esa sesión, sin Navegador', () => {
    kernelWith({});
    render(<SessionWindow sessionId="ses_1" />);
    expect(kernel.options).toEqual({ sessionId: 'ses_1' });
    expect(screen.getByTestId('chat').textContent).toBe('Qué hace suma');
    expect(panel.props?.hiddenPanes).toEqual(['browser']);
    expect(panel.props?.activeSessionId).toBe('ses_1');
    // La carpeta es la de su sesión: no pisa la que recuerda la ventana principal.
    expect(panel.props?.activeSession).toEqual(session);
    expect(panel.props?.rememberWorkspace).toBe(false);
  });

  it('cuando un pedido la pasa a otra sesión, la URL de la ventana dice cuál muestra', () => {
    window.history.replaceState(null, '', '/?window=session&session=ses_1');
    kernelWith({ sessions: [session, { ...session, id: 'ses_2', title: 'Nueva' }], activeSessionId: 'ses_2' });
    render(<SessionWindow sessionId="ses_1" />);
    expect(new URLSearchParams(window.location.search).get('session')).toBe('ses_2');
    expect(new URLSearchParams(window.location.search).get('window')).toBe('session');
  });

  it('si la sesión ya no existe, lo dice en vez de mostrar otra', () => {
    kernelWith({ sessions: [], activeSessionId: null });
    render(<SessionWindow sessionId="ses_1" />);
    expect(screen.getByText('Esta sesión ya no existe.')).toBeTruthy();
    expect(screen.queryByTestId('chat')).toBeNull();
  });
});
