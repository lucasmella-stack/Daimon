import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { IconCheck } from "@tabler/icons-react";

import {
  fetchMailStatus,
  MAIL_HOST_OUTDATED,
  MailError,
  MailNotAvailable,
  type MailAccount,
  type MailStatus,
} from "../../app/mailApi";
import type { Bot } from "../../app/botsApi";
import { botWantsOutlook, isOutlookAddress } from "../../app/mailOutlook";
import { MailProviderLogo } from "../settings/MailProviderLogo";
import { BotBarTitle } from "./BotBar";

/** Dónde se conectan y se reconectan las cuentas: la misma pantalla de Ajustes que las lista. */
const DONDE = "Cerebro → Conexiones → Correo";

/**
 * El bot habla de Outlook y no hay ninguna cuenta de Outlook: la lista sólo tiene cuentas de
 * otro proveedor, y ofrecerlas sin más parecía sugerir que el Gmail era su cuenta.
 */
function outlookSinCuenta(bot: Bot, cuentas: MailAccount[]): boolean {
  return botWantsOutlook(bot) && !cuentas.some((c) => isOutlookAddress(c.email));
}

/** Las cuentas que lleva el bot; un host viejo sólo manda `mail_account`. */
export function cuentasDelBot(bot: Bot): string[] {
  return bot.mail_accounts ?? (bot.mail_account ? [bot.mail_account] : []);
}

/**
 * Las cuentas de correo de un bot (Gmail u otras), dentro de su «Conectar» (`BotConnectMenu`).
 * Puede llevar varias: cada cuenta se tilda o se destilda, y cada cambio manda la
 * lista entera al host; "Sin correo" las saca todas. Una cuenta que el bot lleva pero que ya no
 * está conectada sigue en la lista, con su marca. Mientras no se sabe la lista (cargando, o bóveda
 * cerrada) no se ofrece "Sin correo" ni se cambia nada. El escritorio no conecta cuentas acá.
 */
export function BotMailPicker({
  bot,
  onChange,
}: {
  bot: Bot;
  /** Guarda las cuentas en orden ([] = sin correo); devuelve el motivo si el host las rechazó. */
  onChange: (accounts: string[]) => Promise<string | null>;
}) {
  const [status, setStatus] = useState<MailStatus | null>(null);
  /** El host no tiene correo: el selector se oculta y queda la línea con el motivo. */
  const [unavailable, setUnavailable] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const vivo = useRef(true);

  useEffect(() => {
    vivo.current = true;
    return () => {
      vivo.current = false;
    };
  }, []);

  const leer = useCallback(async () => {
    try {
      const next = await fetchMailStatus();
      if (!vivo.current) return;
      setStatus(next);
      setUnavailable(false);
      setReadError(null);
    } catch (cause) {
      if (!vivo.current) return;
      if (cause instanceof MailNotAvailable) {
        setUnavailable(true);
        return;
      }
      setReadError(cause instanceof MailError ? cause.message : "No se pudieron leer las cuentas de correo.");
    }
  }, []);

  // Se monta al abrir «Conectar»: una cuenta conectada o quitada en Conexiones se ve al tiro.
  useEffect(() => {
    void leer();
  }, [leer]);

  // Sin la lista (cargando, o bóveda cerrada) no se ofrece "Sin correo" ni se manda nada.
  const sinLista = status === null || status.locked;
  const cuentas: MailAccount[] = status && !status.locked ? status.accounts : [];
  const actuales = cuentasDelBot(bot);
  // Sólo se puede decir que una cuenta ya no está conectada cuando la lista se pudo leer.
  const sinConectar = status !== null && !status.locked ? actuales.filter((a) => !cuentas.some((c) => c.email === a)) : [];
  const marca = (cuenta: MailAccount) => (cuenta.status === "reconnect" ? `pide reconectar · ${DONDE}` : "");
  const guardar = async (siguientes: string[]) => {
    if (sinLista) return;
    if (siguientes.join() === actuales.join()) return;
    setSaving(true);
    setProblem(null);
    const motivo = await onChange(siguientes);
    setSaving(false);
    if (motivo) setProblem(motivo);
  };
  // Tildar suma la cuenta al final; destildar la saca. El desplegable queda abierto para tildar otra.
  const alternar = (account: string) =>
    void guardar(actuales.includes(account) ? actuales.filter((a) => a !== account) : [...actuales, account]);

  if (unavailable) {
    return <p className="px-2 py-1.5 text-xs text-ink-muted">{MAIL_HOST_OUTDATED}</p>;
  }

  return (
    <section>
      <BotBarTitle help={`Las cuentas con las que ${bot.name} lee y escribe correo. Se conectan en ${DONDE}.`}>Correo</BotBarTitle>
      <div role="group" aria-label="Cuentas de correo" className="max-h-72 overflow-y-auto">
        {!sinLista && (
          <MailOption
            label="Sin correo"
            checked={actuales.length === 0}
            disabled={saving}
            onPick={() => void guardar([])}
          />
        )}
        {!sinLista &&
          cuentas.map((cuenta) => (
            <MailOption
              key={cuenta.email}
              logo={<MailProviderLogo email={cuenta.email} provider={cuenta.kind === "gmail" ? "gmail" : undefined} size={14} />}
              label={cuenta.email}
              mark={marca(cuenta)}
              checked={actuales.includes(cuenta.email)}
              disabled={saving}
              onPick={() => alternar(cuenta.email)}
            />
          ))}
        {!sinLista &&
          sinConectar.map((vieja) => (
            <MailOption
              key={vieja}
              label={vieja}
              mark={`ya no está conectada · ${DONDE}`}
              checked
              disabled={saving}
              onPick={() => alternar(vieja)}
            />
          ))}
        {sinLista &&
          actuales.map((cuenta) => <MailOption key={cuenta} label={cuenta} checked disabled onPick={() => undefined} />)}
      </div>
      {status === null && readError === null && <p className="px-2 pb-1 pt-2 text-xs text-ink-muted">Leyendo las cuentas…</p>}
      {readError && <p className="px-2 pb-1 pt-2 text-xs text-rose-300">{readError}</p>}
      {status?.locked && (
        <p className="px-2 pb-1 pt-2 text-xs text-ink-muted">Las cuentas guardadas no se pueden leer desde esta compu. Revisalo en {DONDE}.</p>
      )}
      {!sinLista && outlookSinCuenta(bot, cuentas) && (
        <p className="px-2 pb-1 pt-2 text-xs text-amber-300">
          Este bot es de Outlook y no hay ninguna cuenta de Outlook conectada. Conectala con el botón Conectar
          Outlook en {DONDE}.
        </p>
      )}
      {problem && (
        <p role="alert" className="px-2 pb-1 pt-2 text-2xs text-rose-300">
          {problem}
        </p>
      )}
    </section>
  );
}

function MailOption({
  label,
  mark,
  checked,
  disabled,
  onPick,
  logo,
}: {
  label: string;
  logo?: ReactNode;
  mark?: string;
  checked: boolean;
  disabled: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      disabled={disabled}
      onClick={onPick}
      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition hover:bg-field disabled:opacity-60 ${
        checked ? "text-ink" : "text-ink-soft"
      }`}
    >
      {logo}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{label}</span>
        {mark && <span className="block truncate text-2xs text-amber-300">{mark}</span>}
      </span>
      {checked && <IconCheck size={14} className="shrink-0" />}
    </button>
  );
}
