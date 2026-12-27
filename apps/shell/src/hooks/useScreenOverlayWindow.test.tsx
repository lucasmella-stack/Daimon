// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

const win = vi.hoisted(() => ({
  dispatchScreenAction: vi.fn(),
  grantMicrophoneAccess: vi.fn(),
  resizeScreen: vi.fn(),
}));
const capture = vi.hoisted(() => ({
  openScreenStream: vi.fn(),
  stopScreenStream: vi.fn(),
  grabScreens: vi.fn(),
  sendPointedFrame: vi.fn(),
}));
const tauri = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => tauri);
const marked = vi.hoisted(() => ({ composeMarkedFrame: vi.fn() }));
vi.mock('../app/estela.js', async (original) => ({ ...(await original<object>()), ...marked }));
// La decisión de qué ventana hace falta (`screenView`) es la de verdad; sólo se simula hablarle al Rust.
vi.mock('../components/screenoverlay/screenWindow', async (original) => ({ ...(await original<object>()), ...win }));
vi.mock('../app/screenCapture.js', () => capture);

import type { CompanionReply } from '../app/companion';
import type { ScreenChatDraft } from './useScreenChatDraft';
import { ASK_PROMPT, ERROR_VISIBLE_S, useScreenOverlayWindow } from './useScreenOverlayWindow';

const chat = { markRead: vi.fn(), reset: vi.fn(), say: vi.fn(), send: vi.fn(async () => true) } as unknown as ScreenChatDraft;
const mount = (reply: CompanionReply) => renderHook(() => useScreenOverlayWindow(chat, reply));
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const seconds = (n: number) => act(async () => { await vi.advanceTimersByTimeAsync(n * 1000); });

beforeEach(() => {
  vi.useFakeTimers();
  win.dispatchScreenAction.mockResolvedValue(undefined);
  win.grantMicrophoneAccess.mockResolvedValue(true);
  win.resizeScreen.mockResolvedValue(undefined);
  capture.openScreenStream.mockResolvedValue(undefined);
  capture.grabScreens.mockResolvedValue([{ x: 0, y: 0, width: 1920, height: 1080, image: 'CAPTURA' }]);
  capture.sendPointedFrame.mockResolvedValue(undefined);
  tauri.invoke.mockResolvedValue(undefined);
  marked.composeMarkedFrame.mockResolvedValue('MARCADA');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('la pantallita sin tablero: tocar a Daimon hace lo del modo elegido', () => {
  it('en modo voz, tocarlo empieza a escuchar y tocarlo de nuevo corta', async () => {
    const { result } = mount('voice');

    await act(async () => { await result.current.tap(); });
    expect(win.dispatchScreenAction).toHaveBeenLastCalledWith('voice');
    expect(result.current.voiceActive).toBe(true);
    expect(result.current.chatOpen).toBe(false);

    await act(async () => { await result.current.tap(); });
    expect(win.dispatchScreenAction).toHaveBeenLastCalledWith('voice-stop');
    expect(result.current.voiceActive).toBe(false);
  });

  it('sin micrófono no finge que escucha', async () => {
    win.grantMicrophoneAccess.mockResolvedValue(false);
    const { result } = mount('voice');

    await act(async () => { await result.current.tap(); });

    expect(result.current.voiceActive).toBe(false);
    expect(win.dispatchScreenAction).not.toHaveBeenCalled();
  });

  it('en modo escrito, tocarlo abre la caja para escribirle y tocarlo de nuevo la cierra', async () => {
    const { result } = mount('text');

    await act(async () => { await result.current.tap(); });
    expect(result.current.chatOpen).toBe(true);
    expect(win.resizeScreen).toHaveBeenLastCalledWith('wide');
    expect(win.dispatchScreenAction).not.toHaveBeenCalled();

    await act(async () => { await result.current.tap(); });
    expect(result.current.chatOpen).toBe(false);
    expect(win.resizeScreen).toHaveBeenLastCalledWith('compact');
  });
});


/** Lo que manda el Rust cuando el ayudante de la estela cuenta algo (`estela.rs`). */
const helper = (event: object) =>
  act(async () => {
    window.dispatchEvent(new CustomEvent('daimon-estela', { detail: JSON.stringify(event) }));
    await vi.advanceTimersByTimeAsync(0);
  });
const drawn = () => helper({ ev: 'stroke', points: [[10, 10], [20, 20]] });
const commands = () => tauri.invoke.mock.calls.map(([name]) => name);

// Spec 2026-10-18: señalar ya no cuenta ni marca un recuadro. Prende la estela; lo que se
// dibuja con el mouse va marcado y Daimon pregunta qué pasa con eso.
describe('señalar con la estela', () => {
  it('un toque en señalar prende la estela para escribir', async () => {
    const { result } = mount('text');

    await act(async () => { await result.current.point(); });

    expect(tauri.invoke).toHaveBeenCalledWith('estela_start', { mode: 'texto' });
    expect(result.current.estela).toBe('texto');
  });

  it('tocarlo de nuevo mientras mira la apaga sin mandar nada', async () => {
    const { result } = mount('text');
    await act(async () => { await result.current.point(); });

    await act(async () => { await result.current.point(); });
    await settle();

    expect(commands()).toContain('estela_stop');
    expect(result.current.estela).toBeNull();
    expect(capture.sendPointedFrame).not.toHaveBeenCalled();
  });

  it('al soltar el trazo manda la pantalla marcada, abre la caja y pregunta qué pasa con eso', async () => {
    const { result } = mount('voice');
    await act(async () => { await result.current.point(); });

    await drawn();

    // Con el centro de lo marcado: ahí actúa Daimon si se le pide arreglarlo.
    expect(capture.sendPointedFrame).toHaveBeenCalledWith('MARCADA', [15, 15]);
    expect(result.current.chatOpen).toBe(true);
    expect(chat.say).toHaveBeenCalledWith(ASK_PROMPT);
    expect(commands()).toContain('screen_want_keyboard');
    expect(win.resizeScreen).toHaveBeenLastCalledWith('wide');
  });

  // «si elijo por escrito, con la ventana de chat». Lo dicho con Alt+Z se contesta en la caja.
  it('en modo escrito, al terminar de hablarle abre la caja donde llega la respuesta', async () => {
    const { result } = mount('text');

    await act(async () => { await result.current.talk.beforeSaid(); });

    expect(result.current.chatOpen).toBe(true);
  });

  it('en modo voz, hablarle no abre la caja: contesta hablando', async () => {
    const { result } = mount('voice');

    await act(async () => { await result.current.talk.beforeSaid(); });

    expect(result.current.chatOpen).toBe(false);
  });

  // /optimus 18/10/2026: con el micrófono caído, Alt+Z no decía nada.
  it('si el micrófono de Alt+Z no anda, lo dice en el globo', async () => {
    const { result } = mount('voice');

    act(() => { result.current.talk.onError('No se pudo abrir el micrófono.'); });

    expect(result.current.error).toBe('No se pudo abrir el micrófono.');
    expect(win.resizeScreen).toHaveBeenLastCalledWith('wide');
  });

  it('Alt+C (el Rust avisa a la pantallita) hace lo mismo que el botón', async () => {
    const { result } = mount('text');

    act(() => { window.dispatchEvent(new CustomEvent('daimon-screen-select')); });
    await settle();

    expect(result.current.estela).toBe('texto');
  });

  it('si el sistema no entrega la pantalla, no prende la estela y lo dice donde se pueda leer', async () => {
    capture.openScreenStream.mockRejectedValue(Object.assign(new Error('cancelado'), { name: 'NotAllowedError' }));
    const { result } = mount('text');

    await act(async () => { await result.current.point(); });

    expect(commands()).not.toContain('estela_start');
    expect(result.current.estela).toBeNull();
    expect(result.current.chatOpen).toBe(false);
    // El aviso no entra en la ventana chiquita: se abre al costado, como la caja.
    expect(result.current.error).toContain('Alt+Tab');
    expect(win.resizeScreen).toHaveBeenLastCalledWith('wide');
  });

  it('el aviso se va solo y la pantallita vuelve a su tamaño', async () => {
    capture.openScreenStream.mockRejectedValue(new Error('La pantalla no mandó ninguna imagen.'));
    const { result } = mount('voice');
    await act(async () => { await result.current.point(); });
    expect(result.current.error).toBe('La pantalla no mandó ninguna imagen.');

    await seconds(ERROR_VISIBLE_S);

    expect(result.current.error).toBeNull();
    expect(win.resizeScreen).toHaveBeenLastCalledWith('compact');
  });

  it('si no se pudo mandar lo marcado lo dice, y no abre la caja como si hubiera visto algo', async () => {
    capture.sendPointedFrame.mockRejectedValue(new Error('La ventana principal de Daimon no está disponible.'));
    const { result } = mount('text');
    await act(async () => { await result.current.point(); });

    await drawn();

    expect(result.current.error).toBe('La ventana principal de Daimon no está disponible.');
    expect(result.current.chatOpen).toBe(false);
  });

  it('abrir la caja a mano no pone palabras en boca de Daimon', async () => {
    const { result } = mount('text');
    await act(async () => { await result.current.tap(); });

    expect(chat.say).not.toHaveBeenCalled();
  });
});

// Review Focus 2: guardar a Daimon o que la app vuelva al frente con la estela prendida.
describe('la estela no sobrevive a guardar a Daimon', () => {
  it('guardarlo desde la app la apaga sin mandar nada', async () => {
    const { result } = mount('text');
    await act(async () => { await result.current.point(); });

    act(() => { window.dispatchEvent(new CustomEvent('daimon-screen-reset')); });
    await settle();

    expect(commands()).toContain('estela_stop');
    expect(result.current.estela).toBeNull();
    expect(capture.sendPointedFrame).not.toHaveBeenCalled();
  });

  it('que la app vuelva al frente también la apaga', async () => {
    const { result } = mount('text');
    await act(async () => { await result.current.point(); });

    act(() => { window.dispatchEvent(new CustomEvent('daimon-screen-collapse')); });
    await settle();

    expect(result.current.estela).toBeNull();
    expect(capture.sendPointedFrame).not.toHaveBeenCalled();
  });
});

describe('guardar a Daimon desde la app', () => {
  const putAway = () => act(() => { window.dispatchEvent(new CustomEvent('daimon-screen-reset')); });

  it('al volver a sacarlo arranca limpio: sin caja, sin aviso y sin "escuchando"', async () => {
    const { result } = mount('voice');
    await act(async () => { await result.current.tap(); });
    expect(result.current.voiceActive).toBe(true);

    putAway();

    expect(result.current.voiceActive).toBe(false);
    expect(result.current.chatOpen).toBe(false);
    expect(result.current.error).toBeNull();
    expect(capture.stopScreenStream).toHaveBeenCalled();
    expect(chat.reset).toHaveBeenCalled();
  });

  it('un aviso que estaba a la vista no reaparece al volver a sacarlo', async () => {
    capture.openScreenStream.mockRejectedValue(new Error('sin permiso'));
    const { result } = mount('text');
    await act(async () => { await result.current.point(); });
    expect(result.current.error).toBe('sin permiso');

    putAway();

    expect(result.current.error).toBeNull();
  });

  it('la caja de escribir que quedó abierta no reaparece al volver a sacarlo', async () => {
    const { result } = mount('text');
    await act(async () => { await result.current.tap(); });
    expect(result.current.chatOpen).toBe(true);

    putAway();

    expect(result.current.chatOpen).toBe(false);
  });

  it('el reloj de un aviso viejo no le borra el aviso a la sesión siguiente', async () => {
    capture.openScreenStream.mockRejectedValue(new Error('sin permiso'));
    const { result } = mount('text');
    await act(async () => { await result.current.point(); });
    await seconds(ERROR_VISIBLE_S - 2);
    putAway();

    await act(async () => { await result.current.point(); });
    await seconds(3);

    // Pasaron los 10 s del primer aviso, no los del segundo.
    expect(result.current.error).toBe('sin permiso');
  });
});

describe('el tamaño de la ventana sale de lo que hay a la vista', () => {
  const collapse = () => act(() => { window.dispatchEvent(new CustomEvent('daimon-screen-collapse')); });

  it('cerrar la caja con un aviso todavía a la vista no lo recorta', async () => {
    capture.openScreenStream.mockRejectedValue(new Error('sin permiso'));
    const { result } = mount('text');
    await act(async () => { await result.current.point(); });
    await act(async () => { await result.current.tap(); });

    await act(async () => { await result.current.tap(); });

    expect(result.current.chatOpen).toBe(false);
    expect(result.current.error).toBe('sin permiso');
    expect(win.resizeScreen).toHaveBeenLastCalledWith('wide');
  });

  it('la app vuelve al frente con un aviso a la vista: el aviso sigue entero', async () => {
    capture.openScreenStream.mockRejectedValue(new Error('sin permiso'));
    const { result } = mount('text');
    await act(async () => { await result.current.point(); });
    win.resizeScreen.mockClear();

    collapse();
    await settle();

    expect(result.current.error).toBe('sin permiso');
    // El Rust la achicó por su cuenta: se le vuelve a pedir la ancha.
    expect(win.resizeScreen).toHaveBeenLastCalledWith('wide');
  });

  it('un segundo aviso dura lo suyo: el reloj del primero no se lo lleva', async () => {
    capture.openScreenStream.mockRejectedValue(new Error('sin permiso'));
    const { result } = mount('voice');
    await act(async () => { await result.current.point(); });
    await seconds(ERROR_VISIBLE_S - 2);
    await act(async () => { await result.current.point(); });

    await seconds(3);
    expect(result.current.error).toBe('sin permiso');

    await seconds(ERROR_VISIBLE_S);
    expect(result.current.error).toBeNull();
    expect(win.resizeScreen).toHaveBeenLastCalledWith('compact');
  });
});

// Alt+X (atajo global): abre la caja para escribirle, se haya elegido voz o escrito.
describe('el atajo de escribirle', () => {
  const write = () => act(() => { window.dispatchEvent(new CustomEvent('daimon-screen-write')); });

  it('abre la caja aunque Daimon conteste por voz', async () => {
    const { result } = mount('voice');

    write();
    await settle();

    expect(result.current.chatOpen).toBe(true);
    expect(win.resizeScreen).toHaveBeenLastCalledWith('wide');
    expect(chat.markRead).toHaveBeenCalled();
  });

  it('con la caja ya abierta la deja abierta: no es un interruptor', async () => {
    const { result } = mount('text');
    await act(async () => { await result.current.tap(); });

    write();
    await settle();

    expect(result.current.chatOpen).toBe(true);
  });
});

// El Rust muestra la ventana siempre en compacta. Si la página ya tenía algo abierto (la
// caja que pidió el atajo con Daimon guardado), al aparecer le vuelve a pedir su tamaño.
describe('cuando la pantallita aparece', () => {
  it('vuelve a pedir la ventana de lo que tiene a la vista', async () => {
    const { result } = mount('text');
    await act(async () => { await result.current.tap(); });
    win.resizeScreen.mockClear();

    act(() => { window.dispatchEvent(new CustomEvent('daimon-screen-shown')); });
    await settle();

    expect(win.resizeScreen).toHaveBeenLastCalledWith('wide');
  });
});

describe('cerrar', () => {
  // 19/12: cerrar escuchando pasaba por «voice-stop», que manda lo dicho. Ahora «close» corta y tira.
  it('corta la pantalla que estaba mirando, deja de escuchar sin mandar y guarda a Daimon', async () => {
    const { result } = mount('voice');
    await act(async () => { await result.current.tap(); });

    await act(async () => { await result.current.close(); });

    expect(capture.stopScreenStream).toHaveBeenCalled();
    expect(win.dispatchScreenAction.mock.calls.map(([action]) => action)).toEqual(['voice', 'close']);
    expect(result.current.voiceActive).toBe(false);
  });
});

// Fases 4–5: mientras Daimon cuenta lo que hace en la pantalla, la ventana es la ancha (el
// globo no entra en la chiquita) y vuelve a la chiquita cuando ya no hay nada que contar.
describe('la pantallita cuando Daimon cuenta lo que hace', () => {
  it('con algo que contar usa la ventana ancha y después vuelve a la chiquita', async () => {
    const { rerender } = renderHook(({ narrating }) => useScreenOverlayWindow(chat, 'voice', narrating), {
      initialProps: { narrating: true },
    });
    await settle();
    expect(win.resizeScreen).toHaveBeenLastCalledWith('wide');

    rerender({ narrating: false });
    await settle();
    expect(win.resizeScreen).toHaveBeenLastCalledWith('compact');
  });
});

describe('contestar un aviso ahí mismo (18/12)', () => {
  it('write abre la caja y pide el teclado, aunque se haya sacado por voz', async () => {
    const { result } = mount('voice');
    await act(async () => { await result.current.write(); });
    expect(result.current.chatOpen).toBe(true);
    expect(tauri.invoke).toHaveBeenCalledWith('screen_want_keyboard');
  });
});
