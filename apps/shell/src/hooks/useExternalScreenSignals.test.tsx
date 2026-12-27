// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import { emit } from '@tauri-apps/api/event';

vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}) }));
vi.mock('../app/desktopScreenOverlay', () => ({ setDesktopScreenOverlayActive: vi.fn(async () => {}) }));

import { createLiveFrameStore } from '../app/shell/liveScreenFrame';
import { useExternalScreenSignals, type ExternalScreenSignalsInput } from './useExternalScreenSignals';

afterEach(() => {
  cleanup();
  vi.mocked(emit).mockClear();
});

function setup(act?: (text: string) => Promise<boolean>) {
  const send = vi.fn(async () => 'ok');
  const input = {
    act,
    active: true,
    chat: { send, history: [], isThinking: false },
    conversation: { handleSendMessage: vi.fn(async () => '') },
    surface: { dictationMode: false },
    voice: { isListening: false },
    presentation: { bubbleState: 'idle', activeAmplitude: 0 },
    liveFrames: createLiveFrameStore(),
  } as unknown as ExternalScreenSignalsInput;
  const hook = renderHook((props: { active: boolean }) => useExternalScreenSignals({ ...input, active: props.active }), {
    initialProps: { active: true },
  });
  const frame = (payload: string) =>
    window.dispatchEvent(new CustomEvent('daimon-screen-frame', { detail: payload }));
  return {
    send,
    frame,
    hook,
    freshLiveFrame: () => input.liveFrames.fresh(),
    freshPointer: () => input.liveFrames.freshPointer(),
    sendMessage: input.conversation.handleSendMessage as ReturnType<typeof vi.fn>,
  };
}

// La pantallita puede terminar una captura cuando Daimon ya está guardado (el aviso de
// guardarlo viaja a otra ventana). Lo señalado que llega tarde no se queda esperando el
// próximo mensaje del chat.
describe('useExternalScreenSignals: lo señalado con Daimon guardado', () => {
  it('con Daimon afuera, lo señalado queda para el próximo mensaje', () => {
    const { frame, freshLiveFrame } = setup();
    frame('point|AAAA');
    expect(freshLiveFrame()).toBe('AAAA');
  });

  it('con Daimon guardado, lo señalado que llega tarde se descarta', () => {
    const { frame, hook, freshLiveFrame, send } = setup();
    hook.rerender({ active: false });
    frame('point|AAAA');
    frame('shot|BBBB');
    expect(freshLiveFrame()).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
});

// La captura suelta y el vivo de la pantallita abrían turnos de chat por su cuenta. Se
// fueron con su tablero: lo único que llega es lo señalado, y eso nunca abre un turno.
describe('useExternalScreenSignals: sólo lo señalado entra', () => {
  it('lo señalado no abre un turno: espera el mensaje de la persona', () => {
    const { send, frame, freshLiveFrame } = setup();
    frame('point|AAAA');
    expect(send).not.toHaveBeenCalled();
    expect(freshLiveFrame()).toBe('AAAA');
  });

  it('un cuadro de un canal que ya no existe no abre un turno ni se guarda', () => {
    const { send, frame, freshLiveFrame } = setup();
    frame('shot|DDDD');
    frame('live|EEEE');
    expect(send).not.toHaveBeenCalled();
    expect(freshLiveFrame()).toBeNull();
  });

  it('al guardar a Daimon, lo señalado se descarta: no viaja con el próximo mensaje', () => {
    const { frame, hook, freshLiveFrame } = setup();
    frame('point|EEEE');
    expect(freshLiveFrame()).toBe('EEEE');
    hook.rerender({ active: false });
    expect(freshLiveFrame()).toBeNull();
  });
});

describe('useExternalScreenSignals: arreglar lo señalado (fases 4–5 del acompañante)', () => {
  it('lo señalado guarda también el punto, para que Daimon actúe ahí', () => {
    const { frame, freshLiveFrame, freshPointer } = setup();
    frame('point|AAAA|2020,100');
    expect(freshLiveFrame()).toBe('AAAA');
    expect(freshPointer()).toEqual([2020, 100]);
  });

  it('lo escrito en la pantallita pasa primero por las manos: si las tomó, no va al chat', async () => {
    const act = vi.fn(async () => true);
    const { sendMessage } = setup(act);

    window.dispatchEvent(new CustomEvent('daimon-screen-chat', { detail: 'cerrá esta pestaña' }));
    await vi.waitFor(() => expect(act).toHaveBeenCalledWith('cerrá esta pestaña'));

    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('si no era una orden, sigue al chat como siempre', async () => {
    const act = vi.fn(async () => false);
    const { sendMessage } = setup(act);

    window.dispatchEvent(new CustomEvent('daimon-screen-chat', { detail: '¿qué es esto?' }));

    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith('¿qué es esto?'));
  });
});


// 18/12: la respuesta de la nube llega a pedazos. La pantallita la recibía recién al final del turno.
describe('useExternalScreenSignals: la respuesta viaja a la pantallita mientras se escribe', () => {
  const answers = () =>
    vi.mocked(emit).mock.calls.filter(([name]) => name === 'daimon-screen-answer').map(([, payload]) => (payload as { text: string }).text);

  function turn() {
    const handleSendMessage = vi.fn(async () => '');
    const base = {
      active: true,
      conversation: { handleSendMessage },
      surface: { dictationMode: false },
      voice: { isListening: false },
      presentation: { bubbleState: 'idle', activeAmplitude: 0 },
      liveFrames: createLiveFrameStore(),
    };
    const chatAt = (isThinking: boolean, streamingReply: string, history: unknown[] = []) =>
      ({ ...base, chat: { send: vi.fn(), history, isThinking, streamingReply } }) as unknown as ExternalScreenSignalsInput;
    const hook = renderHook((props: ExternalScreenSignalsInput) => useExternalScreenSignals(props), {
      initialProps: chatAt(false, ''),
    });
    return { hook, chatAt, handleSendMessage };
  }

  it('cada pedazo nuevo sale al momento, y el final cierra el turno', async () => {
    const { hook, chatAt, handleSendMessage } = turn();
    window.dispatchEvent(new CustomEvent('daimon-screen-chat', { detail: 'contame algo' }));
    await vi.waitFor(() => expect(handleSendMessage).toHaveBeenCalled());
    hook.rerender(chatAt(true, ''));
    hook.rerender(chatAt(true, 'Un pulpo'));
    hook.rerender(chatAt(true, 'Un pulpo'));
    hook.rerender(chatAt(true, 'Un pulpo tiene tres corazones.'));
    expect(answers()).toEqual(['Un pulpo', 'Un pulpo tiene tres corazones.']);
    hook.rerender(chatAt(false, '', [{ role: 'assistant', content: 'Un pulpo tiene tres corazones.' }]));
    expect(answers().at(-1)).toBe('Un pulpo tiene tres corazones.');
    // Un turno del chat que no vino de la pantallita no le manda nada.
    vi.mocked(emit).mockClear();
    hook.rerender(chatAt(true, 'Otra charla'));
    expect(answers()).toEqual([]);
  });
});
