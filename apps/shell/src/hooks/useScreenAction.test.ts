// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

const runs = vi.hoisted(() => ({ startComputerRun: vi.fn() }));
vi.mock('../app/computerRuns', () => runs);
const events = vi.hoisted(() => ({ emit: vi.fn(async () => undefined) }));
vi.mock('@tauri-apps/api/event', () => events);

import { createLiveFrameStore } from '../app/shell/liveScreenFrame';
import { useScreenAction } from './useScreenAction';

afterEach(() => vi.clearAllMocks());

function mount(settings: { companionHands?: boolean; companionActLevel?: string }, enabled = true) {
  const liveFrames = createLiveFrameStore();
  liveFrames.point('IMAGEN', Date.now(), [2020, 100]);
  const { result } = renderHook(() => useScreenAction({ settings: settings as never, liveFrames, enabled }));
  return { act: result.current, liveFrames };
}

describe('la pantallita: una orden, con las manos prendidas, la hace Daimon', () => {
  it('arranca la corrida con lo dicho, el nivel y el punto señalado, y no va al chat', async () => {
    runs.startComputerRun.mockResolvedValue('comp_1');
    const { act } = mount({ companionHands: true, companionActLevel: 'confirm_each' });

    expect(await act('cerrá esta pestaña')).toBe(true);

    expect(runs.startComputerRun).toHaveBeenCalledWith({ goal: 'cerrá esta pestaña', level: 'confirm_each', pointer: [2020, 100] });
    expect(events.emit).toHaveBeenCalledWith('daimon-screen-action', { runId: 'comp_1' });
  });

  it('con las manos apagadas dice cómo prenderlas y no mueve nada', async () => {
    const { act } = mount({ companionHands: false });

    expect(await act('cerrá esta pestaña')).toBe(true);

    expect(runs.startComputerRun).not.toHaveBeenCalled();
    expect(events.emit).toHaveBeenCalledWith('daimon-screen-answer', { text: expect.stringContaining('Ajustes') });
  });

  it('una charla sigue yendo al chat', async () => {
    const { act } = mount({ companionHands: true });

    expect(await act('¿qué es esto?')).toBe(false);

    expect(runs.startComputerRun).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('sin la pantallita afuera no hace nada: el chat de la app no maneja la compu', async () => {
    const { act } = mount({ companionHands: true }, false);

    expect(await act('cerrá esta pestaña')).toBe(false);
  });

  it('si el host no puede arrancarla, el motivo llega al globo', async () => {
    runs.startComputerRun.mockRejectedValue(new Error('Ya estoy haciendo otra cosa'));
    const { act } = mount({ companionHands: true });

    expect(await act('cerrá esta pestaña')).toBe(true);

    expect(events.emit).toHaveBeenCalledWith('daimon-screen-answer', { text: 'Ya estoy haciendo otra cosa' });
  });
});
