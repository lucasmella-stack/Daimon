// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, waitFor, render as renderRaw, screen } from '@testing-library/react';
import type { AgentSessionSummary } from '@daimon/core';

import { enterArgos, leaveArgos, placeTab, readArgos } from '../app/argos';
import { ShellSidebar, type ShellSidebarProps } from './ShellSidebar';


const render = renderRaw;


const INSTALL = '/home/ana/proyectos/daimon';

vi.mock('../hooks/useInstallRoot', () => ({ useInstallRoot: () => INSTALL }));
vi.mock('./kernel/BrainNav', () => ({ BrainNav: () => null }));

function session(id: string, workspace: string): AgentSessionSummary {
  return { id, title: id, workspace, surface: 'editor', createdAt: 0, updatedAt: 0 };
}

function props(overrides: Partial<ShellSidebarProps> = {}): ShellSidebarProps {
  return {
    activeView: 'editor',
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
    agentSessions: [],
    activeAgentSessionId: null,
    onSelectAgentSession: () => {},
    onNewAgentSession: () => {},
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

afterEach(cleanup);

describe('ShellSidebar — agrupación de repositorios', () => {
  // El bug de la captura: el mismo proyecto aparecía dos veces, como "daimon"
  // y como "daimon-main", porque la barra no le pasaba la raíz al agrupador.
  it('el checkout y su ruta absoluta son un solo repositorio', () => {
    render(
      <ShellSidebar
        {...props({ agentSessions: [session('a', '.'), session('b', INSTALL)] })}
      />,
    );

    expect(screen.getAllByText('daimon')).toHaveLength(1);
    expect(screen.queryByText('daimon-main')).toBeNull();
  });

  it('un workspace local: del editor no dibuja ninguna fila de repositorio', () => {
    render(<ShellSidebar {...props({ editorWorkspace: 'local:8f1c-42aa' })} />);

    expect(screen.queryByText(/^local:/)).toBeNull();
  });
});

describe('ShellSidebar plegada (riel de íconos)', () => {
  afterEach(() => localStorage.clear());

  it('arriba queda el botón de plegar, no el logo; la marca se apaga y sale del lector', () => {
    localStorage.setItem('daimon.sidebar.collapsed', '1');
    const { container } = render(<ShellSidebar {...props({ activeView: 'chat', forceExpanded: false })} />);
    const toggle = screen.getByRole('button', { name: 'Expandir panel' });
    expect(toggle.querySelector('img')).toBeNull();
    const brand = container.querySelector('img[src="/retro/logo-daimon-256.webp"]')!.parentElement!;
    expect(brand.getAttribute('aria-hidden')).toBe('true');
    expect(brand.className).toContain('opacity-0');
  });

  it('el mismo botón pliega y despliega, sin cambiar de lugar en el árbol', () => {
    localStorage.setItem('daimon.sidebar.collapsed', '0');
    render(<ShellSidebar {...props({ activeView: 'chat', forceExpanded: false })} />);
    const toggle = screen.getByRole('button', { name: 'Minimizar panel' });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-label')).toBe('Expandir panel');
    expect(localStorage.getItem('daimon.sidebar.collapsed')).toBe('1');
  });
});

describe('ShellSidebar: paneles en vivo de la pestaña Cerebro', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"detail":"sin host en el test"}', { status: 503 })));
  });
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('en Kernel y en Módulos se ven salud, conectado y dispositivos', async () => {
    for (const view of ['kernel', 'customize'] as const) {
      const { unmount } = render(<ShellSidebar {...props({ activeView: view })} />);
      expect(screen.getByRole('region', { name: 'Salud del equipo' })).toBeTruthy();
      expect(screen.getByRole('region', { name: 'Conectado' })).toBeTruthy();
      expect(screen.getByRole('region', { name: 'Dispositivos' })).toBeTruthy();
      // La consulta al host corre mientras el panel está montado.
      expect(await screen.findByText('sin respuesta')).toBeTruthy();
      unmount();
    }
  });

  it('en otra pestaña no están ni consultan al host', () => {
    render(<ShellSidebar {...props({ activeView: 'chat' })} />);
    expect(screen.queryByRole('region', { name: 'Salud del equipo' })).toBeNull();
    expect(fetch).not.toHaveBeenCalledWith(expect.stringContaining('/v1/system/health'), expect.anything());
  });

  it('con la barra plegada no se montan: no hay lugar', () => {
    localStorage.setItem('daimon.sidebar.collapsed', '1');
    render(<ShellSidebar {...props({ activeView: 'kernel', forceExpanded: false })} />);
    expect(screen.getByRole('button', { name: 'Expandir panel' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Salud del equipo' })).toBeNull();
  });
});

// La pestaña es el Cerebro: adentro vive el Kernel, pero también cómo funciona Daimon
//. Decía "Kernel" y se confundía con su propia sub-pestaña.
describe('ShellSidebar: la pestaña del cerebro', () => {
  afterEach(() => cleanup());

  it('se llama Cerebro, no Kernel', () => {
    render(<ShellSidebar {...props({ activeView: 'chat' })} />);
    expect(screen.getByLabelText('Cerebro')).toBeTruthy();
    expect(screen.queryByLabelText('Kernel')).toBeNull();
  });
});

describe('ShellSidebar en Código', () => {
  it('la barra sólo muestra sesiones: Git y Carpeta están en la barra del chat', () => {
    render(<ShellSidebar {...props({ activeView: 'editor' })} />);
    expect(screen.queryByRole('tab', { name: 'Control de código' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Carpeta de trabajo' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Crear' })).toBeTruthy();
  });

  it('«Crear» abre una sesión y se ve como el del chat, sin recuadro de elegido', () => {
    const onNewAgentSession = vi.fn();
    render(<ShellSidebar {...props({ activeView: 'editor', onNewAgentSession })} />);
    const nuevo = screen.getByRole('button', { name: 'Crear' });
    expect(nuevo.className).not.toContain('keycap');
    fireEvent.click(nuevo);
    expect(onNewAgentSession).toHaveBeenCalledTimes(1);
  });
});

describe('ShellSidebar — fijadas arriba de todo', () => {
  it('las fijadas de cualquier repo van en "Fijadas", arriba de los repos, y no se repiten en su repo', () => {
    const pinnedB = { ...session('fijada-b', 'repos/b'), pinned: true };
    const suelta = session('suelta-a', 'repos/a');
    render(<ShellSidebar {...props({ agentSessions: [suelta, pinnedB] })} />);
    const headers = screen.getAllByText(/^(Fijadas|a|b)$/).map((el) => el.textContent);
    expect(headers[0]).toBe('Fijadas');
    expect(screen.getAllByText('fijada-b')).toHaveLength(1);
    // El repo b se quedó sin sesiones visibles: no tiene que aparecer vacío.
    expect(screen.queryByText('b')).toBeNull();
    expect(screen.getByText('a')).toBeTruthy();
  });

  it('en "Fijadas" no hay "+": una sesión nueva es de un repo', () => {
    const pinnedB = { ...session('fijada-b', 'repos/b'), pinned: true };
    render(<ShellSidebar {...props({ agentSessions: [pinnedB] })} />);
    const pinnedHeader = screen.getByText('Fijadas').closest('div')!;
    expect(pinnedHeader.querySelector('button[aria-label="Nueva sesión de agente"]')).toBeNull();
  });
});

describe('ShellSidebar — con la barra de la ventana (5/11)', () => {
  it('plegado no ocupa nada; abierto no repite la marca ni el botón de plegar', () => {
    const { container, rerender } = render(
      <ShellSidebar {...props({ forceExpanded: false, collapsed: true, chromeInTitleBar: true })} />,
    );
    expect(container.querySelector('aside')).toBeNull();
    rerender(<ShellSidebar {...props({ forceExpanded: false, collapsed: false, chromeInTitleBar: true })} />);
    expect(container.querySelector('aside')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Minimizar panel' })).toBeNull();
    // Las secciones siguen arriba del costado, como en Claude.
    expect(screen.getByRole('tablist', { name: 'Secciones' })).toBeTruthy();
  });

  it('sin la barra de la ventana, plegado queda el riel de íconos', () => {
    const { container } = render(<ShellSidebar {...props({ forceExpanded: false, collapsed: true })} />);
    expect(container.querySelector('aside')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Expandir panel' })).toBeTruthy();
  });
});

describe('ShellSidebar · modo Argos', () => {
  beforeEach(() => localStorage.clear());
  const shownTitles = () => screen.getAllByTestId('agent-session-title').map((el) => el.textContent);
  const shownRepos = () => screen.getAllByTestId('repo-title').map((el) => el.textContent);

  it('las sesiones del modo van juntas arriba de todo, con su color y su proyecto, y en ningún otro lado', () => {
    ['dos', 'fija'].forEach((id) => placeTab(id));
    enterArgos('uno');
    const sessions = [session('uno', 'repos/a'), session('tres', 'repos/b'), session('dos', 'repos/b'), { ...session('fija', 'repos/c'), pinned: true }];
    render(<ShellSidebar {...props({ agentSessions: sessions })} />);
    expect(shownRepos().slice(0, 1)).toEqual(['Modo Argos']);
    // En el orden de las pestañas, y cada una una sola vez.
    expect(shownTitles()).toEqual(['dosb', 'fijac', 'unoa', 'tres']);
    expect([...document.querySelectorAll<HTMLElement>('[data-argos-stripe]')].map((el) => el.style.backgroundColor)).toHaveLength(3);
    // El proyecto que quedó sin sesiones sigue, para crear otra, y no dice que nunca tuvo.
    expect(shownRepos()).toContain('a');
    expect(screen.queryByText(/Escribí abajo para iniciar la primera sesión/)).toBeNull();
  });

  it('una sesión de una carpeta suelta, que no es de ningún proyecto, también lleva su color', () => {
    enterArgos('suelta');
    render(<ShellSidebar {...props({ agentSessions: [session('suelta', 'local:123')] })} />);
    expect(shownTitles()).toEqual(['suelta']);
    expect(document.querySelectorAll('[data-argos-stripe]')).toHaveLength(1);
  });

  it('mover una de su proyecto no desordena las que están en Argos', async () => {
    enterArgos('b');
    const order: Record<string, number> = { a: 0, b: 1, c: 2, d: 3 };
    const sessions = Object.entries(order).map(([id, place]) => ({ ...session(id, 'repos/x'), order: place }));
    render(<ShellSidebar {...props({ agentSessions: sessions, onSetAgentSessionFlags: (id, flags) => { order[id] = flags.order!; } })} />);
    openMenu('d');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mover hacia arriba' }));
    await waitFor(() => expect(order.d).toBeLessThan(order.c!));
    // De vuelta en la lista entera: cada una en un lugar propio, y `b` donde estaba.
    expect(Object.keys(order).sort((x, y) => order[x]! - order[y]!)).toEqual(['a', 'b', 'd', 'c']);
    expect(new Set(Object.values(order)).size).toBe(4);
  });

  it('al salir del modo, cada una vuelve a su proyecto', () => {
    enterArgos('uno');
    leaveArgos();
    render(<ShellSidebar {...props({ agentSessions: [session('uno', 'repos/a')] })} />);
    expect(shownRepos()).toEqual(['a']);
    expect(shownTitles()).toEqual(['uno']);
  });

  const openMenu = (title: string) => fireEvent.click(screen.getByRole('button', { name: `Opciones de ${title}` }));

  it('el «…» de una sesión entra al modo, la abre y deja el Editor a la vista; después ofrece salir', () => {
    const onSelectAgentSession = vi.fn();
    const onSelectView = vi.fn();
    render(
      <ShellSidebar
        {...props({
          agentSessions: [session('uno', 'repos/a'), session('dos', 'repos/b')],
          onSelectAgentSession,
          onSelectView,
          onRenameAgentSession: () => {},
        })}
      />,
    );
    openMenu('dos');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Modo Argos' }));
    expect(readArgos()).toMatchObject({ on: true, tabs: [{ id: 'dos' }] });
    expect(onSelectAgentSession).toHaveBeenCalledWith('dos');
    expect(onSelectView).toHaveBeenCalledWith('editor');

    openMenu('dos');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Salir del modo Argos' }));
    expect(readArgos().on).toBe(false);
    // Salir no cambia la sesión que se está viendo.
    expect(onSelectAgentSession).toHaveBeenCalledOnce();
  });
});
