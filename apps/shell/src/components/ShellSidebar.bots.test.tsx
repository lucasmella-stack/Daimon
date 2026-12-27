// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render as renderRaw, screen } from '@testing-library/react';

import type { Bot } from '../app/botsApi';
import { ShellSidebar, type ShellSidebarProps } from './ShellSidebar';

const render = renderRaw;

vi.mock('../hooks/useInstallRoot', () => ({ useInstallRoot: () => '/repo' }));
vi.mock('./kernel/BrainNav', () => ({ BrainNav: () => null }));

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function bot(id: string, name: string, archived = false): Bot {
  return {
    id,
    name,
    mission: 'Una misión.',
    personality: '',
    eye_style: 'ada',
    shell_color: 'rojo',
    model: "local",
    effort: "",
    daily_wakeups: 48,
    mail_account: "",
    unread: 0,
    tools: [],
    archived,
    created_at: '',
    updated_at: '',
    last_message: '',
    last_at: '',
  };
}

function props(overrides: Partial<ShellSidebarProps> = {}): ShellSidebarProps {
  return {
    activeView: 'chat',
    harband: {
      id: 'daimon-harband',
      label: 'D-Hårband',
      enabled: false,
      materialsReady: false,
      state: 'disabled',
      vision: { enabled: false, endpoint: '', model: '' },
      capabilities: [],
    },
    health: {
      llm: 'up',
      llmModel: 'daimon-x',
      voice: 'up',
      stt: 'down',
      llmUrl: 'http://localhost:8000/v1',
      voiceUrl: 'http://localhost:7869',
      sttUrl: 'http://localhost:8001',
    },
    hostCloud: null,
    chatRoute: null,
    pwa: {
      installable: false,
      installed: false,
      storagePersisted: false,
      wakeLockActive: false,
      promptInstall: async () => 'unavailable',
      requestPersistentStorage: async () => false,
      acquireWakeLock: async () => false,
      releaseWakeLock: async () => {},
    },
    onSelectView: () => {},
    onNewChat: () => {},
    companionActive: false,
    onToggleCompanion: () => {},
    agentSessions: [],
    activeAgentSessionId: null,
    conversations: [],
    activeConversationId: null,
    onSelectConversation: () => {},
    onDeleteConversation: () => {},
    onTogglePinConversation: () => {},
    onRenameConversation: () => {},
    onUpdateConversationAppearance: () => {},
    authUser: null,
    onSignOut: () => {},
    forceExpanded: true,
    ...overrides,
  };
}

function withBots(over: Partial<NonNullable<ShellSidebarProps['bots']>> = {}): NonNullable<ShellSidebarProps['bots']> {
  return {
    list: [bot('bot_1', 'Ecobot'), bot('bot_2', 'Inbox Keeper')],
    archived: [],
    creator: { id: 'daimon', name: 'Mr. Bot Boss', last_message: '', last_at: '' },
    activeThread: 'daimon',
    onSelectThread: vi.fn(),
    ...over,
  };
}

/** En qué orden aparecen estos rótulos al leer la barra de arriba abajo. */
function order(container: HTMLElement, labels: string[]): string[] {
  const text = container.textContent ?? '';
  return [...labels].sort((a, b) => text.indexOf(a) - text.indexOf(b));
}

describe('ShellSidebar — bots', () => {
  it('tocar Chat estando en Proyectos vuelve a la charla', () => {
    const onSelectView = vi.fn();
    render(<ShellSidebar {...props({ activeView: 'projects', onSelectView })} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    expect(onSelectView).toHaveBeenCalledWith('chat');
  });

  it('la sección Bots va entre Proyectos y Recientes, con Mr. Bot Boss primero', () => {
    const { container } = render(<ShellSidebar {...props({ bots: withBots() })} />);

    expect(order(container, ['Proyectos', 'Bots', 'Mr. Bot Boss', 'Ecobot', 'Inbox Keeper', 'Recientes'])).toEqual([
      'Proyectos',
      'Bots',
      'Mr. Bot Boss',
      'Ecobot',
      'Inbox Keeper',
      'Recientes',
    ]);
  });

  it('Bots es el encabezado de la sección, no un botón de navegación', () => {
    const { container } = render(<ShellSidebar {...props({ bots: withBots() })} />);

    // Arriba quedan Nuevo, el acompañante y Proyectos: ninguna entrada "Bots", y la sección viene enseguida.
    const nav = [...container.querySelectorAll('button[aria-label]')].map((button) => button.getAttribute('aria-label') ?? '');
    expect(nav).not.toContain('Bots');
    const projects = nav.indexOf('Proyectos');
    expect(nav[projects - 1]).toMatch(/acompañante$/);
    expect(nav[projects + 1]).toBe('Lista de bots');
  });

  it('tocar a Mr. Bot Boss abre el hilo del creador', () => {
    const bots = withBots({ activeThread: 'bot_1' });
    const onSelectView = vi.fn();
    render(<ShellSidebar {...props({ bots, onSelectView })} />);

    fireEvent.click(screen.getByRole('button', { name: /Mr\. Bot Boss/ }));

    expect(bots.onSelectThread).toHaveBeenCalledWith('daimon');
    expect(onSelectView).toHaveBeenCalledWith('bots');
  });

  it('elegir un bot de la lista abre su charla', () => {
    const bots = withBots();
    const onSelectView = vi.fn();
    render(<ShellSidebar {...props({ bots, onSelectView })} />);

    fireEvent.click(screen.getByRole('button', { name: /Inbox Keeper/ }));

    expect(bots.onSelectThread).toHaveBeenCalledWith('bot_2');
    expect(onSelectView).toHaveBeenCalledWith('bots');
  });

  it('marca lo que se está mirando: el creador o un bot, nunca los dos', () => {
    const view = render(<ShellSidebar {...props({ activeView: 'bots', bots: withBots({ activeThread: 'daimon' }) })} />);
    const current = () => [...view.container.querySelectorAll('[aria-current="page"]')].map((node) => node.textContent);
    expect(current()).toEqual(['Mr. Bot Boss']);

    view.rerender(<ShellSidebar {...props({ activeView: 'bots', bots: withBots({ activeThread: 'bot_2' }) })} />);
    expect(current()).toEqual(['Inbox Keeper']);
  });

  it('en el chat principal ningún bot queda marcado', () => {
    const { container } = render(<ShellSidebar {...props({ activeView: 'chat', bots: withBots({ activeThread: 'bot_2' }) })} />);

    expect(container.querySelector('[aria-current="page"]')).toBeNull();
  });

  it('sin bots creados la sección está igual, con Mr. Bot Boss solo', () => {
    render(<ShellSidebar {...props({ bots: withBots({ list: [] }) })} />);

    expect(screen.getByRole('button', { name: 'Lista de bots' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Mr\. Bot Boss/ })).toBeTruthy();
  });

  it('con un host sin bots la barra queda como antes', () => {
    render(<ShellSidebar {...props()} />);

    expect(screen.queryByRole('button', { name: 'Lista de bots' })).toBeNull();
    expect(screen.queryByText('Mr. Bot Boss')).toBeNull();
    expect(screen.getByRole('button', { name: 'Crear' })).toBeTruthy();
  });
});

describe('ShellSidebar en Código', () => {
  it('el + abre una sesión nueva aunque ya estés en Código y con la barra achicada', () => {
    localStorage.setItem('daimon.sidebar.collapsed', '1');
    const onNewAgentSession = vi.fn();
    const onSelectView = vi.fn();
    render(<ShellSidebar {...props({ activeView: 'editor', forceExpanded: false, onNewAgentSession, onSelectView })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Crear' }));
    expect(onNewAgentSession).toHaveBeenCalledTimes(1);
    expect(onSelectView).toHaveBeenCalledWith('editor');
    localStorage.removeItem('daimon.sidebar.collapsed');
  });

  it('en Código, plegada se esconde entera; en el chat queda el riel de íconos', () => {
    localStorage.setItem('daimon.sidebar.collapsed', '1');
    const view = render(<ShellSidebar {...props({ activeView: 'editor', forceExpanded: false })} />);
    expect(view.container.querySelector('aside')!.className).toContain('md:w-0');
    view.unmount();
    const chat = render(<ShellSidebar {...props({ activeView: 'chat', forceExpanded: false })} />);
    expect(chat.container.querySelector('aside')!.className).toContain('md:w-14');
    localStorage.removeItem('daimon.sidebar.collapsed');
  });

  it('la charla abierta se marca sólo mirando el Chat: en un bot no quedan dos filas elegidas', () => {
    const conversations = [{ id: 'c1', title: 'La tienda', messages: [], createdAt: 1, updatedAt: 1 }] as unknown as ShellSidebarProps['conversations'];
    const marked = () => screen.getByText('La tienda').className.split(' ').includes('font-medium');
    const { rerender } = render(<ShellSidebar {...props({ activeView: 'chat', bots: withBots(), conversations, activeConversationId: 'c1' })} />);
    expect(marked()).toBe(true);
    rerender(<ShellSidebar {...props({ activeView: 'bots', bots: withBots(), conversations, activeConversationId: 'c1' })} />);
    expect(marked()).toBe(false);
  });
});
