import type { Bot } from "@daimon/core";

/**
 * Las cuentas de correo de un bot, en «Conectar» del teléfono. Un bot lleva varias desde el 12/12/2026:
 * el teléfono tilda y destilda igual que el escritorio y manda la lista entera. Mandar una sola
 * (`mail_account`) reemplazaba la lista y le sacaba al bot las demás cuentas sin avisar.
 */
export function cuentasDelBot(bot: Bot): string[] {
  return bot.mail_accounts ?? (bot.mail_account ? [bot.mail_account] : []);
}

/** Tildar suma la cuenta al final, destildar la saca; "" es "Sin correo" y las saca todas. */
export function alternarCuenta(actuales: readonly string[], cuenta: string): string[] {
  if (cuenta === "") return [];
  return actuales.includes(cuenta) ? actuales.filter((c) => c !== cuenta) : [...actuales, cuenta];
}
