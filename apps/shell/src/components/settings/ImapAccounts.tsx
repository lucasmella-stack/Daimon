import { useEffect, useRef, useState, type FormEvent } from "react";

import {
  connectImap,
  connectOutlook,
  disconnectImap,
  providerFor,
  resetImap,
  type ImapAccount,
  type ImapSecurity,
  type ImapStatus,
} from "../../app/imapApi";
import { messageOf } from "../../app/errorText";
import { EngineRow } from "../stack/EngineTiles";
import { MailProviderLogo } from "./MailProviderLogo";
import { Button, FOCUS_RING } from "../ui/panel";

const INPUT = `w-full rounded-lg bg-field px-3 py-1.5 text-xs text-ink placeholder:text-ink-faint ${FOCUS_RING}`;
const SELECT = `rounded-lg bg-field px-2 py-1.5 text-xs text-ink ${FOCUS_RING}`;

type Servers = {
  imap_host: string;
  imap_port: string;
  imap_security: ImapSecurity;
  smtp_host: string;
  smtp_port: string;
  smtp_security: ImapSecurity;
  username: string;
};

/** Mientras se espera a Microsoft se relee cada 3 s, con tope de 5 min (como Gmail). */
const POLL_MS = 3_000;
const WAIT_MAX_MS = 5 * 60_000;

const NO_SERVERS: Servers = {
  imap_host: "",
  imap_port: "993",
  imap_security: "ssl",
  smtp_host: "",
  smtp_port: "465",
  smtp_security: "ssl",
  username: "",
};

/**
 * Las cuentas de correo que no son Gmail, dentro de su cajita: las conectadas y el formulario para
 * sumar otra. Con un proveedor conocido alcanzan la dirección y la contraseña de aplicación; con uno
 * que no, se escriben los servidores. La contraseña se manda una vez y el campo se vacía antes.
 */
export function ImapAccounts({
  status,
  reload,
  only,
  notice,
  onRemoved,
}: {
  status: ImapStatus;
  reload: () => void;
  /** La cajita de una cuenta conectada: sólo esa fila, sin los formularios para agregar otra. */
  only?: string;
  /** Un aviso que llega de afuera: el de una cuenta que se quitó desde su propia cajita. */
  notice?: string | null;
  /** Al quitar desde la cajita de la cuenta, la cajita desaparece: el aviso se muestra en otro lado. */
  onRemoved?: (text: string) => void;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [manual, setManual] = useState(false);
  const [servers, setServers] = useState<Servers>(NO_SERVERS);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(
    notice ? { ok: true, text: notice } : null,
  );
  const [asking, setAsking] = useState<string | null>(null);
  const [outlookLink, setOutlookLink] = useState<string | null>(null);
  const before = useRef<Set<string> | null>(null);

  const domain = email.trim().toLowerCase().split("@")[1] ?? "";
  const provider = providerFor(status, email);
  const blocked = domain ? status.unsupported[domain] : undefined;
  const needsServers =
    manual || (domain.includes(".") && !provider && !blocked);
  const set = (key: keyof Servers, value: string) =>
    setServers((current) => ({ ...current, [key]: value }));

  const run = async (action: () => Promise<string>, fallback: string) => {
    setBusy(true);
    setResult(null);
    setAsking(null);
    try {
      setResult({ ok: true, text: await action() });
    } catch (error) {
      setResult({ ok: false, text: messageOf(error, fallback) });
    } finally {
      setBusy(false);
    }
  };

  // Esperando a Microsoft: se relee al volver el foco y cada tanto; la cuenta nueva corta la espera.
  useEffect(() => {
    if (!outlookLink) return;
    const poll = window.setInterval(reload, POLL_MS);
    const stop = window.setTimeout(() => {
      before.current = null;
      setOutlookLink(null);
      setResult({
        ok: false,
        text: "Se cortó la espera. Si ya entraste con Microsoft, tocá Conectar Outlook otra vez.",
      });
    }, WAIT_MAX_MS);
    window.addEventListener("focus", reload);
    return () => {
      window.clearInterval(poll);
      window.clearTimeout(stop);
      window.removeEventListener("focus", reload);
    };
  }, [outlookLink, reload]);

  useEffect(() => {
    if (!before.current) return;
    const added = status.accounts.find(
      (account) =>
        account.status === "ok" &&
        account.provider === "outlook" &&
        !before.current?.has(accountKey(account)),
    );
    if (!added) return;
    before.current = null;
    setOutlookLink(null);
    setResult({ ok: true, text: `Conectada: ${added.email}` });
  }, [status.accounts]);

  const connectWithMicrosoft = () =>
    void run(async () => {
      const { auth_url, opened } = await connectOutlook();
      before.current = new Set(status.accounts.map(accountKey));
      // Siempre se muestra el enlace: "se abrió" no garantiza que la persona vea la ventana.
      setOutlookLink(auth_url);
      return opened
        ? "Se abrió Microsoft en tu navegador: entrá con tu cuenta y aceptá. Si no ves la ventana, copiá este enlace."
        : "No pude abrir el navegador desde Daimon. Copiá este enlace y abrilo en el tuyo; la cuenta aparece sola.";
    }, "No se pudo abrir el inicio de sesión de Microsoft.");

  const connect = (event: FormEvent) => {
    event.preventDefault();
    const secret = password;
    // La contraseña no se queda en pantalla: el campo se vacía antes de pedir nada.
    setPassword("");
    void run(async () => {
      const extra = needsServers
        ? {
            imap_host: servers.imap_host.trim(),
            imap_port: Number(servers.imap_port),
            imap_security: servers.imap_security,
            smtp_host: servers.smtp_host.trim(),
            smtp_port: Number(servers.smtp_port),
            smtp_security: servers.smtp_security,
            ...(servers.username.trim()
              ? { username: servers.username.trim() }
              : {}),
          }
        : {};
      const account = await connectImap({
        email: email.trim(),
        password: secret,
        ...extra,
      });
      setEmail("");
      setManual(false);
      setServers(NO_SERVERS);
      reload();
      return `Conectada: ${account.email}`;
    }, "No se pudo conectar la cuenta.");
  };

  const disconnect = (address: string) =>
    run(async () => {
      await disconnectImap(address);
      const text = `Se quitó ${address} de esta compu. La contraseña de aplicación sigue existiendo en tu proveedor: borrala ahí si ya no la usás.`;
      onRemoved?.(text);
      reload();
      return text;
    }, "No se pudo quitar la cuenta.");

  const reset = () =>
    run(async () => {
      await resetImap();
      reload();
      return "Listo: ya podés conectar de nuevo.";
    }, "No se pudo empezar de nuevo.");

  const feedback = result && (
    <p
      role={result.ok ? "status" : "alert"}
      className={`px-4 py-2.5 text-xs ${result.ok ? "text-ink-soft" : "text-red-400"}`}
    >
      {result.text}
    </p>
  );

  if (status.locked) {
    return (
      <>
        <div className="space-y-2 px-4 py-3">
          <p className="text-xs text-ink-muted">
            Las cuentas guardadas no se pueden leer desde esta compu. Empezar de
            nuevo las borra; después hay que volver a conectarlas.
          </p>
          {asking === "reset" ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-ink-muted">
                ¿Borrar las cuentas guardadas?
              </span>
              <Button
                variant="danger"
                onClick={() => void reset()}
                disabled={busy}
              >
                Sí, borrar
              </Button>
              <Button
                variant="ghost"
                onClick={() => setAsking(null)}
                disabled={busy}
              >
                Cancelar
              </Button>
            </div>
          ) : (
            <Button onClick={() => setAsking("reset")} disabled={busy}>
              Empezar de nuevo
            </Button>
          )}
        </div>
        {feedback}
      </>
    );
  }

  // «Otra cuenta» es para agregar: cada cuenta conectada ya tiene su cajita.
  const shown = only
    ? status.accounts.filter((account) => account.email === only)
    : [];
  const hasOutlook = status.accounts.some(
    (account) => account.provider === "outlook",
  );
  const outlookHere = only
    ? shown.some((account) => account.provider === "outlook")
    : !hasOutlook;
  const outlookExpired = shown.some(
    (account) =>
      account.provider === "outlook" && account.status === "reconnect",
  );

  return (
    <>
      {shown.map((account) => (
          <EngineRow
            key={account.email}
            title={
              <span className="flex min-w-0 items-center gap-2">
                <MailProviderLogo
                  email={account.email}
                  provider={account.provider}
                />
                <span className="truncate">{account.email}</span>
              </span>
            }
            detail={
              account.status === "reconnect"
                ? account.provider === "outlook"
                  ? "Microsoft pidió entrar de nuevo: tocá Conectar Outlook."
                  : "El servidor rechazó la contraseña: conectala de nuevo en «Otra cuenta»."
                : account.imap_host
                  ? `por ${account.imap_host}`
                  : "conectada"
            }
          >
            {asking === account.email ? (
              <>
                <Button
                  variant="danger"
                  onClick={() => void disconnect(account.email)}
                  disabled={busy}
                >
                  Sí, quitar
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => setAsking(null)}
                  disabled={busy}
                >
                  Cancelar
                </Button>
              </>
            ) : (
              <Button
                variant="ghost"
                onClick={() => setAsking(account.email)}
                disabled={busy}
              >
                Quitar
              </Button>
            )}
          </EngineRow>
        ))}
      {status.outlook && outlookHere && (
        <div className="space-y-2 px-4 py-3">
          <Button
            variant={outlookExpired ? "primary" : "ghost"}
            onClick={connectWithMicrosoft}
            disabled={busy}
          >
            {only && !outlookExpired
              ? "Agregar otra cuenta de Outlook"
              : "Conectar Outlook"}
          </Button>
          {outlookLink && (
            <input
              readOnly
              aria-label="Enlace para entrar con Microsoft"
              value={outlookLink}
              onFocus={(event) => event.currentTarget.select()}
              className={INPUT}
            />
          )}
        </div>
      )}
      {!only && (
        <form className="space-y-2 px-4 py-3" onSubmit={connect}>
          <input
            type="email"
            aria-label="Dirección"
            placeholder="Dirección"
            autoComplete="off"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className={INPUT}
          />
          {blocked && <p className="text-xs text-ink-muted">{blocked}</p>}
          {provider && (
            <p className="text-xs text-ink-muted">{provider.hint}</p>
          )}
          <input
            type="password"
            aria-label="Contraseña de aplicación"
            placeholder="Contraseña de aplicación"
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className={INPUT}
          />
          {needsServers && (
            <div className="space-y-2">
              <ServerFields
                label="Entrada (IMAP)"
                prefix="imap"
                servers={servers}
                set={set}
              />
              <ServerFields
                label="Salida (SMTP)"
                prefix="smtp"
                servers={servers}
                set={set}
              />
              <input
                aria-label="Usuario"
                placeholder="Usuario (vacío = la dirección)"
                autoComplete="off"
                value={servers.username}
                onChange={(event) => set("username", event.target.value)}
                className={INPUT}
              />
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              variant="primary"
              disabled={busy || !email.trim() || !password || Boolean(blocked)}
            >
              {busy ? "Probando…" : "Conectar"}
            </Button>
            {provider && !manual && (
              <Button
                variant="ghost"
                onClick={() => setManual(true)}
                disabled={busy}
              >
                Elegir servidores
              </Button>
            )}
          </div>
        </form>
      )}
      {feedback}
    </>
  );
}

/** Una cuenta en un momento: cambia si se conecta de nuevo o si deja de estar vencida. */
function accountKey(account: ImapAccount): string {
  return `${account.email}:${account.connected_at}:${account.status}`;
}

function isLoopback(host: string): boolean {
  const name = host.trim().toLowerCase();
  return (
    name === "localhost" ||
    name === "127.0.0.1" ||
    name === "::1" ||
    name.endsWith(".localhost")
  );
}

function ServerFields({
  label,
  prefix,
  servers,
  set,
}: {
  label: string;
  prefix: "imap" | "smtp";
  servers: Servers;
  set: (key: keyof Servers, value: string) => void;
}) {
  return (
    <div className="space-y-1">
      <p className="text-2xs text-ink-faint">{label}</p>
      <div className="flex gap-2">
        <input
          aria-label={`Servidor de ${prefix === "imap" ? "entrada" : "salida"}`}
          placeholder={
            prefix === "imap" ? "imap.tudominio.com" : "smtp.tudominio.com"
          }
          autoComplete="off"
          value={servers[`${prefix}_host`]}
          onChange={(event) => set(`${prefix}_host`, event.target.value)}
          className={`${INPUT} min-w-0 flex-1`}
        />
        <input
          aria-label={`Puerto de ${prefix === "imap" ? "entrada" : "salida"}`}
          inputMode="numeric"
          value={servers[`${prefix}_port`]}
          onChange={(event) =>
            set(`${prefix}_port`, event.target.value.replace(/\D/g, ""))
          }
          className={`${INPUT} w-16 shrink-0`}
        />
        <select
          aria-label={`Seguridad de ${prefix === "imap" ? "entrada" : "salida"}`}
          value={servers[`${prefix}_security`]}
          onChange={(event) => set(`${prefix}_security`, event.target.value)}
          className={SELECT}
        >
          <option value="ssl">SSL</option>
          <option value="starttls">STARTTLS</option>
          {/* Sin cifrar sólo hacia esta misma compu (un puente local); el host rechaza cualquier otro. */}
          {isLoopback(servers[`${prefix}_host`]) && (
            <option value="plain">Sin cifrar</option>
          )}
        </select>
      </div>
    </div>
  );
}
