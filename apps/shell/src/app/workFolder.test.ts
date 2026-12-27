// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const tauri = vi.hoisted(() => ({ runtime: false, invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: tauri.invoke }));
vi.mock('./embeddedBrowser', () => ({ isTauriRuntime: () => tauri.runtime }));

import { loadWorkFolder, pickWorkFolder, saveWorkFolder, WORK_FOLDER_KEY } from './workFolder';

beforeEach(() => {
  localStorage.clear();
  tauri.runtime = false;
  tauri.invoke.mockReset();
});

describe('pickWorkFolder', () => {
  it('en el escritorio usa el diálogo nativo y devuelve la ruta absoluta', async () => {
    tauri.runtime = true;
    tauri.invoke.mockResolvedValue('/home/ana/proyectos/mi-app');
    expect(await pickWorkFolder()).toBe('/home/ana/proyectos/mi-app');
    expect(tauri.invoke).toHaveBeenCalledWith('pick_folder', expect.objectContaining({ title: expect.any(String) }));
  });

  it('en el escritorio abre el diálogo en la última carpeta elegida', async () => {
    tauri.runtime = true;
    saveWorkFolder('/home/ana/proyectos/anterior');
    tauri.invoke.mockResolvedValue(null);
    await pickWorkFolder();
    expect(tauri.invoke).toHaveBeenCalledWith('pick_folder', expect.objectContaining({ startIn: '/home/ana/proyectos/anterior' }));
  });

  it('en el escritorio cancelar devuelve null', async () => {
    tauri.runtime = true;
    tauri.invoke.mockResolvedValue(null);
    expect(await pickWorkFolder()).toBeNull();
  });

  it('si el diálogo nativo falla (ej. falta xdg-desktop-portal), el rechazo de invoke se propaga', async () => {
    tauri.runtime = true;
    const error = new Error('No se pudo abrir el diálogo de carpetas del sistema (¿falta xdg-desktop-portal?)');
    tauri.invoke.mockRejectedValue(error);
    await expect(pickWorkFolder()).rejects.toThrow(/xdg-desktop-portal/);
  });

  it('en el navegador pide la ruta escrita y no toca Tauri', async () => {
    const prompt = vi.fn().mockReturnValue('  repos/mi-app ');
    expect(await pickWorkFolder(prompt)).toBe('repos/mi-app');
    expect(tauri.invoke).not.toHaveBeenCalled();
    expect(await pickWorkFolder(() => null)).toBeNull();
  });
});

describe('work folder persistence', () => {
  it('recuerda la carpeta elegida y la olvida con null', () => {
    saveWorkFolder('/home/ana/x');
    expect(localStorage.getItem(WORK_FOLDER_KEY)).toBe('/home/ana/x');
    expect(loadWorkFolder()).toBe('/home/ana/x');
    saveWorkFolder(null);
    expect(loadWorkFolder()).toBeNull();
  });
});
