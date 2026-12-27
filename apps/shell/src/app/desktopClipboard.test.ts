// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import { readDesktopClipboardImage } from './desktopClipboard';

type WithTauri = Window & { __TAURI_INTERNALS__?: unknown };

describe('readDesktopClipboardImage', () => {
  beforeEach(() => {
    invoke.mockReset();
    (window as WithTauri).__TAURI_INTERNALS__ = {};
  });
  afterEach(() => {
    delete (window as WithTauri).__TAURI_INTERNALS__;
  });

  it('en la app de escritorio, la imagen del portapapeles llega como un PNG', async () => {
    invoke.mockResolvedValue('QUJD');
    const file = await readDesktopClipboardImage();
    expect(invoke).toHaveBeenCalledWith('read_clipboard_image');
    expect([file?.name, file?.type, file?.size]).toEqual(['pegada.png', 'image/png', 3]);
  });

  it('sin imagen en el portapapeles no hay archivo', async () => {
    invoke.mockResolvedValue(null);
    await expect(readDesktopClipboardImage()).resolves.toBeNull();
  });

  it('en el navegador no hay a quién preguntarle', async () => {
    delete (window as WithTauri).__TAURI_INTERNALS__;
    await expect(readDesktopClipboardImage()).resolves.toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });
});
