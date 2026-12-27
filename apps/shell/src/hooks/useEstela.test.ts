// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

const tauri = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => tauri);
const capture = vi.hoisted(() => ({ openScreenStream: vi.fn(), grabScreens: vi.fn(), sendPointedFrame: vi.fn() }));
vi.mock('../app/screenCapture.js', () => capture);
const estela = vi.hoisted(() => ({ composeMarkedFrame: vi.fn() }));
vi.mock('../app/estela.js', async (original) => ({ ...(await original<object>()), ...estela }));

import { logger } from '../app/logger';
import { useEstela } from './useEstela';

const SCREENS = [{ x: 0, y: 0, width: 1920, height: 1080, image: 'PANTALLA' }];
const onAsk = vi.fn();
const onError = vi.fn();
const mount = () => renderHook(() => useEstela({ onAsk, onError }));
/** Lo que manda el Rust cuando el ayudante cuenta algo (`estela.rs`). */
const helper = (event: object) =>
  act(async () => {
    window.dispatchEvent(new CustomEvent('daimon-estela', { detail: JSON.stringify(event) }));
    await vi.advanceTimersByTimeAsync(0);
  });
const stroke = (...points: Array<[number, number]>) => helper({ ev: 'stroke', points });
const commands = () => tauri.invoke.mock.calls.map(([name]) => name);
const order: string[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  order.length = 0;
  capture.openScreenStream.mockImplementation(async () => { order.push('permiso'); });
  tauri.invoke.mockImplementation(async (name: string) => { order.push(name); });
  capture.grabScreens.mockResolvedValue(SCREENS);
  capture.sendPointedFrame.mockResolvedValue(undefined);
  estela.composeMarkedFrame.mockResolvedValue('MARCADA');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('escribiendo (Alt+C, el botón señalar)', () => {
  // Review Focus 4: el diálogo del sistema nunca puede quedar debajo de la capa.
  it('pide el permiso de pantalla antes de prender la capa', async () => {
    const { result } = mount();

    await act(async () => { await result.current.start('texto'); });

    // La capa se prepara (sin mostrarse) antes del diálogo: si no se puede dibujar, no se pide
    // la pantalla para nada (revisión final, I2).
    expect(order).toEqual(['estela_ready', 'permiso', 'estela_start']);
    expect(tauri.invoke).toHaveBeenCalledWith('estela_start', { mode: 'texto' });
    expect(result.current.mode).toBe('texto');
  });

  it('al soltar el trazo apaga la capa, manda la pantalla marcada y pregunta', async () => {
    const { result } = mount();
    await act(async () => { await result.current.start('texto'); });

    await stroke([10, 10], [20, 20]);

    expect(commands()).toContain('estela_stop');
    expect(capture.grabScreens).toHaveBeenCalledTimes(1);
    expect(estela.composeMarkedFrame).toHaveBeenCalledWith(SCREENS, [{ points: [[10, 10], [20, 20]] }]);
    // Con el punto señalado (el centro de lo marcado): ahí actúa Daimon si se le pide arreglarlo.
    expect(capture.sendPointedFrame).toHaveBeenCalledWith('MARCADA', [15, 15]);
    expect(onAsk).toHaveBeenCalledTimes(1);
    expect(result.current.mode).toBeNull();
  });
});

describe('hablando (Alt+Z)', () => {
  it('los trazos se juntan y van todos juntos al terminar de hablar', async () => {
    const { result } = mount();
    await act(async () => { await result.current.start('voz'); });

    await stroke([10, 10], [20, 20]);
    await stroke([30, 30], [40, 40]);
    expect(capture.sendPointedFrame).not.toHaveBeenCalled();

    let sent = false;
    await act(async () => { sent = await result.current.finish(); });

    expect(sent).toBe(true);
    expect(estela.composeMarkedFrame).toHaveBeenCalledWith(SCREENS, [
      { points: [[10, 10], [20, 20]] },
      { points: [[30, 30], [40, 40]] },
    ]);
    expect(capture.sendPointedFrame).toHaveBeenCalledTimes(1);
    expect(onAsk).not.toHaveBeenCalled();
  });

  it('sin trazos no captura nada', async () => {
    const { result } = mount();
    await act(async () => { await result.current.start('voz'); });

    let sent = true;
    await act(async () => { sent = await result.current.finish(); });

    expect(sent).toBe(false);
    expect(capture.grabScreens).not.toHaveBeenCalled();
    expect(commands()).toContain('estela_stop');
  });

  it('si ya se miraba para escribir, pasa a ser la de hablar sin apagarse', async () => {
    const { result } = mount();
    await act(async () => { await result.current.start('texto'); });

    await act(async () => { await result.current.start('voz'); });

    expect(result.current.mode).toBe('voz');
    expect(commands()).not.toContain('estela_stop');
  });

  // Review Focus 1: Alt+Z apretado y soltado enseguida.
  it('soltado antes de que la capa termine de prenderse, la apaga y no manda nada', async () => {
    let started!: () => void;
    tauri.invoke.mockImplementation((name: string) =>
      name === 'estela_start' ? new Promise<void>((resolve) => { started = resolve; }) : Promise.resolve(),
    );
    const { result } = mount();
    let starting!: Promise<void>;
    act(() => { starting = result.current.start('voz'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    let finishing!: Promise<boolean>;
    act(() => { finishing = result.current.finish(); });
    await act(async () => { started(); await starting; });

    expect(await finishing).toBe(false);
    expect(commands()).toContain('estela_stop');
    expect(capture.grabScreens).not.toHaveBeenCalled();
  });
});

describe('cancelar y apagarse', () => {
  // Revisión final, C1: un diálogo de permiso largo no puede dejar la capa prendida y la
  // pantallita creyéndola apagada (los clicks quedaban tragados sin salida).
  it('si el diálogo de permiso tarda más que la espera, la cuenta arranca recién con la capa', async () => {
    let granted!: () => void;
    capture.openScreenStream.mockImplementation(() => new Promise<void>((resolve) => { granted = resolve; }));
    const { result } = mount();
    let starting!: Promise<void>;
    act(() => { starting = result.current.start('texto'); });

    await act(async () => { await vi.advanceTimersByTimeAsync(25_000); });
    await act(async () => { granted(); await starting; });

    expect(result.current.mode).toBe('texto');
    expect(commands()).toContain('estela_start');
  });

  it('cancelado mientras el sistema preguntaba, no prende la capa después', async () => {
    let granted!: () => void;
    capture.openScreenStream.mockImplementation(() => new Promise<void>((resolve) => { granted = resolve; }));
    const { result } = mount();
    let starting!: Promise<void>;
    act(() => { starting = result.current.start('texto'); });
    // El sistema ya está preguntando (el diálogo está abierto).
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    act(() => { result.current.cancel(); });

    await act(async () => { granted(); await starting; });

    expect(commands()).not.toContain('estela_start');
    expect(result.current.mode).toBeNull();
  });

  it('un cancel del ayudante apaga la capa aunque la pantallita la crea apagada', async () => {
    mount();

    await helper({ ev: 'cancel' });

    expect(commands()).toContain('estela_stop');
  });

  // Revisión final, I1: la espera de 20 s la cuenta el ayudante (la pantallita queda tapada y
  // WebKitGTK frena sus relojes); cuando se cumple avisa con "idle".
  it('con la estela de escribir, el aviso de que se cumplió la espera la apaga sin mandar', async () => {
    const { result } = mount();
    await act(async () => { await result.current.start('texto'); });

    await helper({ ev: 'idle' });

    expect(result.current.mode).toBeNull();
    expect(capture.sendPointedFrame).not.toHaveBeenCalled();
  });

  // Revisión final, I6: hablando, la espera apaga la capa pero lo dibujado va al soltar.
  it('hablando, la espera apaga la capa y lo dibujado igual va al soltar Alt+Z', async () => {
    const { result } = mount();
    await act(async () => { await result.current.start('voz'); });
    expect(result.current.looking).toBe(true);
    await stroke([10, 10], [20, 20]);

    await helper({ ev: 'idle' });
    expect(commands()).toContain('estela_stop');
    // /optimus: Daimon seguía brillando y diciendo "Mirando" con la capa ya apagada.
    expect(result.current.looking).toBe(false);
    let sent = false;
    await act(async () => { sent = await result.current.finish(); });

    expect(sent).toBe(true);
    expect(estela.composeMarkedFrame).toHaveBeenCalledWith(SCREENS, [{ points: [[10, 10], [20, 20]] }]);
  });

  it('si la capa no se puede preparar, ni siquiera pide la pantalla', async () => {
    tauri.invoke.mockImplementation(async (name: string) => {
      if (name === 'estela_ready') throw 'No se puede dibujar sobre la pantalla: no hay XWayland';
    });
    const { result } = mount();

    await act(async () => { await result.current.start('voz'); });

    expect(capture.openScreenStream).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('XWayland') }));
    expect(result.current.mode).toBeNull();
  });

  it('el click derecho apaga sin mandar nada', async () => {
    const { result } = mount();
    await act(async () => { await result.current.start('voz'); });
    await stroke([10, 10], [20, 20]);

    await helper({ ev: 'cancel' });

    expect(commands()).toContain('estela_stop');
    expect(result.current.mode).toBeNull();
    let sent = true;
    await act(async () => { sent = await result.current.finish(); });
    expect(sent).toBe(false);
    expect(capture.sendPointedFrame).not.toHaveBeenCalled();
  });

  // /optimus 18/10/2026: si apagar la capa que toma el mouse falla, queda rastro.
  it('si apagar la capa falla, lo deja en el registro', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    tauri.invoke.mockImplementation(async (name: string) => {
      if (name === 'estela_stop') throw 'el ayudante no contesta';
    });
    const { result } = mount();
    await act(async () => { await result.current.start('texto'); });

    await act(async () => { result.current.cancel(); await vi.advanceTimersByTimeAsync(0); });

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('estela'), expect.anything());
    warn.mockRestore();
  });

  it('un aviso del ayudante que no se entiende queda en el registro', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    mount();

    await act(async () => {
      window.dispatchEvent(new CustomEvent('daimon-estela', { detail: '{roto' }));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('el puntero llega para que Daimon lo mire', async () => {
    const { result } = mount();
    await act(async () => { await result.current.start('texto'); });

    await helper({ ev: 'pointer', x: 2020, y: 100 });

    expect(result.current.pointer).toEqual([2020, 100]);
  });

  // Review Focus 5: sin XWayland o sin GTK en Python.
  it('si la capa no se puede prender, lo dice y no queda mirando', async () => {
    tauri.invoke.mockImplementation(async (name: string) => {
      if (name === 'estela_start') throw 'No se puede dibujar sobre la pantalla: no hay XWayland';
    });
    const { result } = mount();

    await act(async () => { await result.current.start('texto'); });

    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('XWayland') }));
    expect(result.current.mode).toBeNull();
  });
});
