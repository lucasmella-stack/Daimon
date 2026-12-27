import { afterEach, describe, expect, it, vi } from 'vitest';

const tauri = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => tauri);

import { forgetScreenPermission, getScreenPermission } from './screenPermission';

afterEach(() => vi.clearAllMocks());

describe('screenPermission: el permiso de pantalla que guarda el sistema', () => {
  it('pregunta al Rust si la captura es nativa y si ya hay permiso', async () => {
    tauri.invoke.mockResolvedValue({ native: true, granted: true });
    expect(await getScreenPermission()).toEqual({ native: true, granted: true });
    expect(tauri.invoke).toHaveBeenCalledWith('screen_permission');
  });

  it('fuera de Tauri no hay permiso guardado del que hablar', async () => {
    tauri.invoke.mockRejectedValue(new Error('no hay Tauri'));
    expect(await getScreenPermission()).toEqual({ native: false, granted: false });
  });

  it('olvidar devuelve si había uno, y un fallo llega con su motivo', async () => {
    tauri.invoke.mockResolvedValue(true);
    expect(await forgetScreenPermission()).toBe(true);
    expect(tauri.invoke).toHaveBeenCalledWith('forget_screen_permission');

    tauri.invoke.mockRejectedValue('No se pudo olvidar el permiso de pantalla (permission denied).');
    await expect(forgetScreenPermission()).rejects.toThrow('permission denied');
  });
});
