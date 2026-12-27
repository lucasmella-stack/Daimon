// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const win = vi.hoisted(() => ({
  startDragging: vi.fn(async () => undefined),
  startResizeDragging: vi.fn(async (_d: string) => undefined),
  minimize: vi.fn(async () => undefined),
  toggleMaximize: vi.fn(async () => undefined),
  close: vi.fn(async () => undefined),
  isMaximized: vi.fn(async () => false),
  onResized: vi.fn(async (_cb: () => void) => () => undefined),
  outerSize: vi.fn(async () => ({ width: 1280, height: 820 })),
  scaleFactor: vi.fn(async () => 1),
  setSize: vi.fn(async (_size: { width: number; height: number }) => undefined),
  center: vi.fn(async () => undefined),
}));
const monitor = vi.hoisted(() => ({ workArea: { size: { width: 1920, height: 1048 } } }));
const runtime = vi.hoisted(() => ({ tauri: true }));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => win,
  currentMonitor: async () => monitor,
  PhysicalSize: class {
    constructor(
      public width: number,
      public height: number,
    ) {}
  },
}));
vi.mock('../../app/embeddedBrowser', () => ({ isTauriRuntime: () => runtime.tauri }));

import { WindowFrame } from './WindowFrame';
import { TitleBarPortal } from './titleBarSlot';

beforeEach(() => {
  runtime.tauri = true;
  win.isMaximized.mockResolvedValue(false);
  win.outerSize.mockResolvedValue({ width: 1280, height: 820 });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function frame() {
  return render(
    <WindowFrame title="Daimon">
      <p>la app</p>
    </WindowFrame>,
  );
}

describe('la barra de la ventana es de la app', () => {
  it('en el navegador la barra es la misma, con los controles de la app y sin los de la ventana', () => {
    runtime.tauri = false;
    render(
      <WindowFrame title="Daimon">
        <p>la app</p>
        <TitleBarPortal>
          <button type="button">Plegar</button>
        </TitleBarPortal>
      </WindowFrame>,
    );
    const bar = screen.getByRole('banner', { name: 'Daimon' });
    expect(screen.getByText('la app')).toBeTruthy();
    expect(bar.contains(screen.getByRole('button', { name: 'Plegar' }))).toBe(true);
    expect(screen.queryByRole('button', { name: 'Minimizar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cerrar' })).toBeNull();
    expect(document.querySelector('[data-resize]')).toBeNull();
    fireEvent.pointerDown(bar, { button: 0, detail: 1 });
    expect(win.startDragging).not.toHaveBeenCalled();
    // En pantallas chicas manda la barra del teléfono.
    expect(bar.className).toContain('hidden md:flex');
  });

  it('los tres botones minimizan, maximizan y cierran', async () => {
    frame();
    // Apretar un botón no arrastra la ventana: el pointerdown llega a la barra igual.
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Minimizar' }), { button: 0, detail: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Minimizar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Maximizar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(win.minimize).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(win.toggleMaximize).toHaveBeenCalledTimes(1));
    expect(win.close).toHaveBeenCalledTimes(1);
    expect(win.startDragging).not.toHaveBeenCalled();
  });

  it('arrastrar desde lo vacío mueve la ventana; el doble click la maximiza', async () => {
    frame();
    const bar = screen.getByRole('banner');
    fireEvent.pointerDown(bar, { button: 0, detail: 1 });
    expect(win.startDragging).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(bar, { button: 0, detail: 2 });
    await waitFor(() => expect(win.toggleMaximize).toHaveBeenCalledTimes(1));
    expect(win.startDragging).toHaveBeenCalledTimes(1);
    // El botón derecho no arrastra.
    fireEvent.pointerDown(bar, { button: 2, detail: 1 });
    expect(win.startDragging).toHaveBeenCalledTimes(1);
  });

  it('los ocho bordes cambian el tamaño, cada uno en su dirección', () => {
    frame();
    const edges = [...document.querySelectorAll<HTMLElement>('[data-resize]')];
    expect(edges.map((e) => e.dataset.resize).sort()).toEqual(
      ['East', 'North', 'NorthEast', 'NorthWest', 'South', 'SouthEast', 'SouthWest', 'West'],
    );
    fireEvent.pointerDown(edges.find((e) => e.dataset.resize === 'SouthEast')!, { button: 0 });
    expect(win.startResizeDragging).toHaveBeenCalledWith('SouthEast');
  });

  it('maximizada no tiene bordes y el botón dice «Restaurar»', async () => {
    win.isMaximized.mockResolvedValue(true);
    frame();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Restaurar' })).toBeTruthy());
    expect(document.querySelector('[data-resize]')).toBeNull();
  });

  it('una acción que el sistema rechaza no rompe la app: queda en la consola', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    win.close.mockRejectedValueOnce(new Error('sin permiso'));
    frame();
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(String(warn.mock.calls[0]?.[0])).toContain('cerrar');
    warn.mockRestore();
  });

  it('la app pone sus controles adentro de la barra', async () => {
    render(
      <WindowFrame title="Daimon">
        <TitleBarPortal>
          <button type="button">del costado</button>
        </TitleBarPortal>
      </WindowFrame>,
    );
    const bar = screen.getByRole('banner');
    await waitFor(() => expect(bar.textContent).toContain('del costado'));
  });

});

describe('el cuadrado achica una ventana que ocupa toda la pantalla', () => {
  // 20/12: la ventana abría del tamaño de la pantalla sin estar «maximizada». El cuadrado la
  // maximizaba (sin cambio a la vista) y al volver la dejaba igual: no había forma de achicarla.
  it('sin estar maximizada pero del tamaño de la pantalla, la achica y la centra', async () => {
    win.outerSize.mockResolvedValue({ width: 1920, height: 1048 });
    frame();
    fireEvent.click(screen.getByRole('button', { name: 'Maximizar' }));

    await waitFor(() => expect(win.setSize).toHaveBeenCalledTimes(1));
    const size = win.setSize.mock.calls[0]![0];
    expect(size.width).toBeLessThan(1920);
    expect(size.height).toBeLessThan(1048);
    await waitFor(() => expect(win.center).toHaveBeenCalledTimes(1));
    expect(win.toggleMaximize).not.toHaveBeenCalled();
  });

  it('maximizada, el cuadrado la restaura como siempre', async () => {
    win.isMaximized.mockResolvedValue(true);
    win.outerSize.mockResolvedValue({ width: 1920, height: 1048 });
    frame();
    fireEvent.click(await screen.findByRole('button', { name: 'Restaurar' }));

    await waitFor(() => expect(win.toggleMaximize).toHaveBeenCalledTimes(1));
    expect(win.setSize).not.toHaveBeenCalled();
  });

  it('el doble click en la barra hace lo mismo', async () => {
    win.outerSize.mockResolvedValue({ width: 1920, height: 1048 });
    frame();
    fireEvent.pointerDown(screen.getByRole('banner'), { button: 0, detail: 2 });

    await waitFor(() => expect(win.setSize).toHaveBeenCalledTimes(1));
  });
});
