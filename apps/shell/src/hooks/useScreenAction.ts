import { useCallback, useRef, useEffect } from 'react';
import { emit } from '@tauri-apps/api/event';

import { DEFAULT_COMPANION_ACT_LEVEL } from '../app/companion';
import { startComputerRun } from '../app/computerRuns';
import { detectScreenAction } from '../app/screenAction';
import type { DaimonSettings } from '../app/settingsTypes';
import type { LiveFrameStore } from '../app/shell/liveScreenFrame';
import { messageOf } from '../app/errorText';

const HANDS_OFF_ANSWER =
  'Para hacerlo yo necesito usar el mouse y el teclado: prendelo en Ajustes → Cómo te habla → «Que use el mouse y el teclado».';

/**
 * Lo que se le dice a la pantallita (Alt+Z o la caja), antes de que vaya al chat: si es una orden
 * de hacer algo en la pantalla y las manos están prendidas, Daimon lo hace (fases 4–5 del
 * acompañante); la corrida vive en el host y la pantallita la cuenta (`useScreenActionRun`).
 *
 * Devuelve si se ocupó del pedido. Si no (es charla, o la pantallita no está afuera), el pedido
 * sigue al chat como siempre.
 */
export function useScreenAction(options: {
  settings: Pick<DaimonSettings, 'companionHands' | 'companionActLevel'>;
  liveFrames: LiveFrameStore;
  enabled: boolean;
}): (text: string) => Promise<boolean> {
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  return useCallback(async (text: string) => {
    const { settings, liveFrames, enabled } = latest.current;
    if (!enabled || !detectScreenAction(text)) return false;
    if (settings.companionHands !== true) {
      await emit('daimon-screen-answer', { text: HANDS_OFF_ANSWER }).catch(() => {});
      return true;
    }
    const pointer = liveFrames.freshPointer() ?? undefined;
    try {
      const runId = await startComputerRun({
        goal: text,
        level: settings.companionActLevel ?? DEFAULT_COMPANION_ACT_LEVEL,
        ...(pointer ? { pointer } : {}),
      });
      await emit('daimon-screen-action', { runId });
    } catch (cause) {
      const message = messageOf(cause);
      await emit('daimon-screen-answer', { text: message }).catch(() => {});
    }
    return true;
  }, []);
}
