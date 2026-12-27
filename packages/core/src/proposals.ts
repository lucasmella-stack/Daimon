/**
 * Lo que un bot propone hacer y espera un sí (un correo o una acción MCP que escribe): cómo se
 * titula, qué dice cada estado y cuándo venció. Lo usan la tarjeta del escritorio (`BotMailProposal`)
 * y la del teléfono: hasta el 29/11 cada una tenía su copia, y la del teléfono no conocía las MCP.
 */
import type { MailProposal, MailProposalStatus } from "./bots";

/** Lo que un temporizador espera de una vez: un poco menos de 24 días (el máximo es 2^31-1 ms). */
export const MAX_TIMER_MS = 2_000_000_000;

/** Lo que dice la tarjeta de qué es, antes de los datos. */
export function proposalTitle(proposal: MailProposal): string {
  if (proposal.kind === "mcp") return `Quiere usar una herramienta de ${proposal.server_label ?? "un servicio"}`;
  if (proposal.kind === "reply") {
    return proposal.reply_subject ? `Quiere contestar: ${proposal.reply_subject}` : "Quiere contestar un correo";
  }
  if (proposal.kind === "draft") return "Quiere mandar este borrador";
  return "Quiere mandar un correo nuevo";
}

const MAIL_STATUS: Record<Exclude<MailProposalStatus, "pending">, string> = {
  executing: "Enviando…",
  done: "Enviado.",
  failed: "No se envió.",
  outcome_unknown: "No sé si salió. Mirá Enviados antes de pedirlo de nuevo.",
  expired: "El correo se venció: ya no se puede aprobar. Pedile al bot que lo proponga de nuevo.",
  discarded: "Descartado.",
};

const MCP_STATUS: Record<Exclude<MailProposalStatus, "pending">, string> = {
  executing: "Haciéndolo…",
  done: "Hecho.",
  failed: "No se hizo.",
  outcome_unknown: "No sé si se hizo. Revisalo en el servicio antes de pedirlo de nuevo.",
  expired: "Se venció: ya no se puede aprobar. Pedile al bot que la proponga de nuevo.",
  discarded: "Descartada.",
};

/** Qué dice una propuesta que ya no está pendiente. */
export function proposalStatusText(proposal: MailProposal, status: Exclude<MailProposalStatus, "pending">): string {
  return (proposal.kind === "mcp" ? MCP_STATUS : MAIL_STATUS)[status];
}

/** Los estados que se dicen como problema (en rojo). */
export function isBadProposalStatus(status: MailProposalStatus): boolean {
  return status === "failed" || status === "outcome_unknown" || status === "expired";
}

/** Si a esa hora (ms) ya pasó el vencimiento. Sin vencimiento, o uno ilegible, no vence. */
export function proposalExpired(iso: string | null, now: number): boolean {
  if (!iso) return false;
  const moment = Date.parse(iso);
  return !Number.isNaN(moment) && moment <= now;
}

/** El estado que se muestra: una pendiente cuyo plazo pasó ya es vencida, aunque el host no la haya relevado. */
export function shownProposalStatus(proposal: MailProposal, now: number): MailProposalStatus {
  return proposal.status === "pending" && proposalExpired(proposal.expires_at, now) ? "expired" : proposal.status;
}

/** «29 nov, 14:05»: el vencimiento, en la hora de quien mira. */
export function proposalDate(iso: string): string {
  const moment = new Date(iso);
  if (Number.isNaN(moment.getTime())) return iso;
  return moment.toLocaleString("es-AR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

/**
 * El aviso de una lectura propuesta: aprobarla corre ésta sola, y lo que la deja correr sin preguntar es
 * prenderla en Conexiones. `null` si no es una lectura.
 */
export function proposalReadText(proposal: MailProposal): string | null {
  if (proposal.kind !== "mcp" || !(proposal.read || proposal.first_read)) return null;
  const label = proposal.server_label ?? "el servicio";
  return `Es una lectura de ${label}. Si querés que corra sin preguntarte, prendela en Cerebro → Conexiones → ${label}.`;
}

/** Los argumentos de una acción MCP, enteros y legibles: es lo que se aprueba. */
export function proposalArgs(proposal: MailProposal): string {
  return JSON.stringify(proposal.args ?? {}, null, 2);
}
