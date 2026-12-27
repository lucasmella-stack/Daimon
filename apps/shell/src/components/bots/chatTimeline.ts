import type { BotMessage, MailProposal } from "../../app/botsApi";

export type TimelineEntry =
  | { kind: "message"; message: BotMessage }
  | { kind: "proposal"; proposal: MailProposal };

function at(iso: string): number {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
}

/**
 * La charla con los correos propuestos en su momento: cada tarjeta va antes del primer mensaje
 * posterior a ella, no al pie. Una propuesta ya enviada de ayer no queda pegada a la caja debajo
 * de lo que se habló hoy. La que no tiene hora válida, o es la más nueva, va al final.
 */
export function chatTimeline(messages: BotMessage[], proposals: MailProposal[]): TimelineEntry[] {
  const pending = [...proposals].sort((a, b) => at(a.created_at) - at(b.created_at));
  const entries: TimelineEntry[] = [];
  for (const message of messages) {
    const time = at(message.created_at);
    // Un mensaje sin hora no ubica nada: las tarjetas esperan al próximo que la tenga.
    while (Number.isFinite(time) && pending.length && at(pending[0]!.created_at) <= time) {
      entries.push({ kind: "proposal", proposal: pending.shift()! });
    }
    entries.push({ kind: "message", message });
  }
  for (const proposal of pending) entries.push({ kind: "proposal", proposal });
  return entries;
}
