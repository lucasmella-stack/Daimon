// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const win = vi.hoisted(() => ({
  getCurrentWindow: vi.fn(),
  outerPosition: vi.fn(),
  outerSize: vi.fn(),
  currentMonitor: vi.fn(),
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: win.getCurrentWindow,
  currentMonitor: win.currentMonitor,
}));

import { ScreenSideButtons } from './ScreenSideButtons';

/** Una ventana de 336 px con su borde izquierdo en `x`, sobre un monitor de 1920. */
function placeWindowAt(x: number) {
  win.getCurrentWindow.mockReturnValue({ outerPosition: win.outerPosition, outerSize: win.outerSize });
  win.outerPosition.mockResolvedValue({ x, y: 400 });
  win.outerSize.mockResolvedValue({ width: 336, height: 336 });
  win.currentMonitor.mockResolvedValue({ position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const toolbar = () => screen.getByRole('toolbar', { name: 'Daimon acompañante' });
const mount = (over: Partial<Parameters<typeof ScreenSideButtons>[0]> = {}) =>
  render(<ScreenSideButtons looking={false} onPoint={vi.fn()} onClose={vi.fn()} onAtom={vi.fn()} {...over} />);

// Pedido de Lucas (6/10): el tablero de seis teclas ya no se abre. Quedan dos
// botones simples al lado de Daimon: señalar, y la cruz debajo.
describe('ScreenSideButtons, los dos botones de la pantallita', () => {
  // 17/12: arriba de todo, el átomo de Hablationx.
  it('son tres: el átomo, señalar y cerrar abajo, y cada uno hace lo suyo', () => {
    placeWindowAt(100);
    const onAtom = vi.fn();
    const onPoint = vi.fn();
    const onClose = vi.fn();
    mount({ onAtom, onPoint, onClose });

    const keys = screen.getAllByRole('button');
    expect(keys.map((key) => key.getAttribute('aria-label'))).toEqual([
      'Hablationx: usá la compu hablándole',
      'Señalar algo de la pantalla',
      'Guardar a Daimon',
    ]);
    // El átomo propio (trazo que se afina, como el de la referencia de Lucas), no el de Tabler.
    expect(keys[0]!.querySelectorAll('svg path')).toHaveLength(3);
    expect(keys[0]!.querySelectorAll('svg circle')).toHaveLength(4);
    fireEvent.click(keys[0]!);
    expect(onAtom).toHaveBeenCalledTimes(1);
    expect(onPoint).not.toHaveBeenCalled();
    fireEvent.click(keys[1]!);
    expect(onPoint).toHaveBeenCalledTimes(1);
    fireEvent.click(keys[2]!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // Spec 2026-10-18: señalar prende la estela; ya no hay cuenta ni recuadro.
  it('mientras la estela mira, señalar queda apretado y tocarlo de nuevo la apaga', () => {
    placeWindowAt(100);
    const onPoint = vi.fn();
    mount({ looking: true, onPoint });

    const point = screen.getByRole('button', { name: 'Mirando: dibujá lo que querés mostrarle' });
    expect(point.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(point);
    expect(onPoint).toHaveBeenCalledTimes(1);
  });

  it('con la pantallita sobre el lado derecho, salen hacia la izquierda', async () => {
    placeWindowAt(1500);
    mount();

    await waitFor(() => expect(toolbar().dataset.side).toBe('left'));
    expect(toolbar().style.right).toBe('calc(50% + 44px)');
    expect(toolbar().style.left).toBe('');
  });

  it('sobre el lado izquierdo, salen hacia la derecha', async () => {
    placeWindowAt(100);
    mount();

    await waitFor(() => expect(win.currentMonitor).toHaveBeenCalled());
    await waitFor(() => expect(toolbar().style.left).toBe('calc(50% + 44px)'));
    expect(toolbar().dataset.side).toBe('right');
  });

  // En el navegador (preview, dev) `getCurrentWindow` tira en el acto, no en la promesa.
  it('fuera de Tauri, donde pedir la ventana tira en el acto, no se rompen', async () => {
    win.getCurrentWindow.mockImplementation(() => {
      throw new TypeError("Cannot read properties of undefined (reading 'metadata')");
    });
    mount();

    await waitFor(() => expect(win.getCurrentWindow).toHaveBeenCalled());
    expect(toolbar().dataset.side).toBe('right');
  });
});
