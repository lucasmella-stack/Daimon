import type { Bot } from "./botsApi";

/** Los dominios de Microsoft: el host los rechaza por IMAP porque piden su propio inicio de sesión. */
const OUTLOOK = /\b(outlook|hotmail|live\.com|msn\.com)\b/i;

export function isOutlookAddress(email: string): boolean {
  return OUTLOOK.test(email);
}

/** El nombre o la misión del bot hablan de Outlook: su correo es ése, no el de otro proveedor. */
export function botWantsOutlook(bot: Pick<Bot, "name" | "mission">): boolean {
  return OUTLOOK.test(`${bot.name} ${bot.mission ?? ""}`);
}
