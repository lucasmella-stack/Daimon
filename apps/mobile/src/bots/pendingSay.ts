/**
 * Algo para decirle a un bot desde otra pantalla (su escritorio, sus programadas): se deja acá, se vuelve
 * a su charla y la charla lo manda, que es donde se ve la respuesta.
 */
export interface PendingSay {
  text: string;
  /** Sólo si el bot sigue esperando que tomes su computadora: «Ya terminé» sin pedido no le dice nada. */
  ifAsked?: boolean;
}

const pending = new Map<string, PendingSay>();

export function leaveForChat(botId: string, say: PendingSay): void {
  pending.set(botId, say);
}

/** Lo que hay que decirle, una sola vez; `null` si no hay nada o ya no corresponde. */
export function takeForChat(botId: string, asked: boolean): string | null {
  const say = pending.get(botId);
  if (!say) return null;
  pending.delete(botId);
  return say.ifAsked && !asked ? null : say.text;
}
