import { describe, expect, it, vi } from 'vitest';

import { appMenuItems, type AppMenuActions } from './appMenu';

function actions(overrides: Partial<AppMenuActions> = {}): AppMenuActions {
  return {
    activeView: 'chat',
    onNewChat: vi.fn(),
    onNewSession: vi.fn(),
    onOpenSettings: vi.fn(),
    onQuit: vi.fn(),
    onEdit: vi.fn(),
    sidebarCollapsed: false,
    onToggleSidebar: vi.fn(),
    onFontScale: vi.fn(),
    onToggleFullscreen: vi.fn(),
    canBack: false,
    canForward: true,
    onBack: vi.fn(),
    onForward: vi.fn(),
    onSelectView: vi.fn(),
    onAskDaimon: vi.fn(),
    onAbout: vi.fn(),
    ...overrides,
  };
}

const sub = (id: string, a: AppMenuActions) => appMenuItems(a).find((item) => item.id === id)!.submenu!;

describe('appMenuItems', () => {
  it('Edición manda el comando a lo enfocado y muestra el atajo', () => {
    const a = actions();
    const copiar = sub('edicion', a).find((item) => item.label === 'Copiar')!;
    expect(copiar.shortcut).toBe('Ctrl+C');
    copiar.onSelect();
    expect(a.onEdit).toHaveBeenCalledWith('copy');
  });

  it('Ver cambia la letra como Ctrl + / − / 0', () => {
    const a = actions();
    const ver = sub('ver', a);
    ver.find((item) => item.id === 'zoom-in')!.onSelect();
    ver.find((item) => item.id === 'zoom-reset')!.onSelect();
    expect(a.onFontScale).toHaveBeenNthCalledWith(1, 1);
    expect(a.onFontScale).toHaveBeenNthCalledWith(2, 0);
  });

  it('Ir: Atrás se apaga sin historia y la sección actual va tildada', () => {
    const ir = sub('ir', actions({ activeView: 'editor' }));
    expect(ir.find((item) => item.id === 'back')!.disabled).toBe(true);
    expect(ir.find((item) => item.id === 'forward')!.disabled).toBe(false);
    expect(ir.filter((item) => item.checked).map((item) => item.label)).toEqual(['Editor']);
  });
});
