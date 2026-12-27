// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const tauri = vi.hoisted(() => ({ runtime: false, invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: tauri.invoke }));
vi.mock('./embeddedBrowser', () => ({ isTauriRuntime: () => tauri.runtime }));

import { resolveSessionFolder, useDesktopOpeners } from './desktopOpeners';

beforeEach(() => {
  tauri.runtime = false;
  tauri.invoke.mockReset();
});

describe('resolveSessionFolder', () => {
  const root = '/home/ana/daimon';

  it('una carpeta absoluta queda igual', () => {
    expect(resolveSessionFolder('/home/ana/otro', root)).toBe('/home/ana/otro');
    expect(resolveSessionFolder('C:\\Users\\nacho\\repo', 'C:\\daimon')).toBe('C:\\Users\\nacho\\repo');
  });

  it('vacía o relativa se resuelve contra la instalación', () => {
    expect(resolveSessionFolder('', root)).toBe(root);
    expect(resolveSessionFolder('.', root)).toBe(root);
    expect(resolveSessionFolder('.daimon-runtime/worktrees/run1', root)).toBe(`${root}/.daimon-runtime/worktrees/run1`);
    expect(resolveSessionFolder('./repos/app', `${root}/`)).toBe(`${root}/repos/app`);
  });

  it('una ruta relativa con .. no se sale de la instalación', () => {
    expect(resolveSessionFolder('../../etc', '/home/ana/daimon')).toBeNull();
    expect(resolveSessionFolder('repos/../../x', '/home/ana/daimon')).toBeNull();
    expect(resolveSessionFolder('repos/..x', '/home/ana/daimon')).toBe('/home/ana/daimon/repos/..x');
  });

  it('sin la raíz de la instalación no hay carpeta', () => {
    expect(resolveSessionFolder('repos/app', '')).toBeNull();
    expect(resolveSessionFolder('', '')).toBeNull();
  });
});

describe('useDesktopOpeners', () => {
  it('fuera de la app de escritorio no hay nada que ofrecer, y no se pregunta', () => {
    const { result } = renderHook(() => useDesktopOpeners());
    expect(result.current).toBeNull();
    expect(tauri.invoke).not.toHaveBeenCalled();
  });

  it('en el escritorio ofrece los programas instalados y abre la carpeta en el elegido', async () => {
    tauri.runtime = true;
    tauri.invoke.mockImplementation(async (command: string) => (command === 'installed_programs' ? ['code', 'files'] : undefined));
    const { result } = renderHook(() => useDesktopOpeners());
    await waitFor(() => expect(result.current?.programs).toEqual(['code', 'files']));

    await result.current?.openIn('code', '/home/ana/daimon');
    expect(tauri.invoke).toHaveBeenCalledWith('open_folder_in', { program: 'code', path: '/home/ana/daimon' });
    await result.current?.openWindow('ses_1', 'Qué hace suma');
    expect(tauri.invoke).toHaveBeenCalledWith('open_session_window', { sessionId: 'ses_1', title: 'Qué hace suma' });
  });

  it('un programa que el escritorio no conoce no se ofrece', async () => {
    tauri.runtime = true;
    tauri.invoke.mockResolvedValue(['code', 'emacs', 'files']);
    const { result } = renderHook(() => useDesktopOpeners());
    await waitFor(() => expect(result.current?.programs).toEqual(['code', 'files']));
  });
});
