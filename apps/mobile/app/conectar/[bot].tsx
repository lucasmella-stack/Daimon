import { useCallback, useEffect, useState } from "react";
import { Linking, Pressable, StyleSheet, View } from "react-native";
import type { BotChanges, ConnectService, ConnectStart, MailProvider, MailStatus } from "@daimon/core";
import { IconCheck, IconPlug } from "@tabler/icons-react-native";
import * as Clipboard from "expo-clipboard";
import { useFocusEffect, useLocalSearchParams } from "expo-router";

import { useBots } from "../../src/bots/BotsProvider";
import { connectClient, mailClient } from "../../src/bots/client";
import { connectLists, isServerAddress, newMailAccount, serviceOutcome, type Waiting } from "../../src/bots/connectList";
import { alternarCuenta, cuentasDelBot } from "../../src/bots/mailAccounts";
import { BotPage, rowStyle } from "../../src/components/BotPage";
import { ConnectorIcon, MailLogo } from "../../src/components/BrandIcons";
import { Retry } from "../../src/components/Retry";
import { SearchField } from "../../src/components/SearchField";
import { T } from "../../src/components/ui";
import { colors, ICON_STROKE, radius } from "../../src/theme";
import { repeat } from "../../src/daimon/repeat";

/** Mientras se inicia sesión en el navegador, cada cuánto se mira si ya quedó. */
const POLL_MS = 3000;

const MAILS: { id: MailProvider; label: string }[] = [
  { id: "gmail", label: "Gmail" },
  { id: "outlook", label: "Outlook" },
];

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/**
 * Conectar un bot con lo que sea: correo, apps y cualquier servidor MCP por su dirección,
 * en una sola lista. Tildado, el bot lo usa. Lo que falta conectar se pide de acá y se termina iniciando
 * sesión en el navegador de la PC; cuando queda, se le tilda solo a este bot.
 */
export default function BotConnect() {
  const { bot: botParam } = useLocalSearchParams<{ bot: string }>();
  const botId = String(botParam ?? "");
  const bots = useBots();
  const bot = bots.bots.find((candidate) => candidate.id === botId) ?? null;

  const [query, setQuery] = useState("");
  const [servers, setServers] = useState<ConnectService[] | null>(null);
  const [locked, setLocked] = useState(false);
  const [mail, setMail] = useState<MailStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** Lo que se está conectando, y qué hay que hacer para terminarlo. */
  const [waiting, setWaiting] = useState<{ what: Waiting; label: string; start: ConnectStart } | null>(null);

  const load = useCallback(async () => {
    const [services, accounts] = await Promise.allSettled([connectClient.services(), mailClient.fetchStatus()]);
    if (services.status === "fulfilled") {
      setServers(services.value.servers);
      setLocked(services.value.locked);
    }
    if (accounts.status === "fulfilled") setMail(accounts.value);
    const failed = [services, accounts].find((result) => result.status === "rejected");
    setError(failed ? messageOf(failed.reason) : null);
  }, []);
  useFocusEffect(useCallback(() => void load(), [load]));

  const save = async (changes: BotChanges) => {
    setSaving(true);
    setError(await bots.updateBot(botId, changes));
    setSaving(false);
  };

  const botServers = bot?.mcp_servers ?? [];
  const botMails = bot ? cuentasDelBot(bot) : [];

  /** Quedó conectado: se le tilda a este bot, que para eso se lo pidió. */
  const enable = async (what: Waiting, account: string | null) => {
    setWaiting(null);
    if (what.kind === "mail" && account && !botMails.includes(account)) await save({ mail_accounts: [...botMails, account] });
    if (what.kind === "service" && !botServers.includes(what.id)) await save({ mcp_servers: [...botServers, what.id] });
  };

  // Con algo esperando, se relee hasta que quede conectado o el host diga que no se pudo.
  useEffect(() => {
    if (!waiting) return;
    let alive = true;
    const { what } = waiting;
    const look = async () => {
      try {
        if (what.kind === "mail") {
          const status = await mailClient.fetchStatus();
          if (!alive) return;
          setMail(status);
          const account = newMailAccount(what.before, status.accounts);
          if (account) await enable(what, account);
          return;
        }
        const status = await connectClient.services();
        if (!alive) return;
        setServers(status.servers);
        const outcome = serviceOutcome(what.id, status.servers);
        if (outcome?.ok) await enable(what, null);
        else if (outcome) {
          setWaiting(null);
          setError(outcome.error);
        }
      } catch (cause) {
        // Un corte de red en el medio: la próxima vuelta vuelve a mirar.
        console.warn("Daimon: no se pudo mirar si ya quedó conectado:", cause);
      }
    };
    const stop = repeat(look, POLL_MS);
    return () => {
      alive = false;
      stop();
    };
    // `enable` lee el bot de este render; cada cambio del bot vuelve a armar la espera.
  }, [waiting, bot]);

  const start = async (label: string, what: Waiting, ask: () => Promise<ConnectStart>) => {
    setSaving(true);
    setError(null);
    setWaiting(null);
    try {
      const answer = await ask();
      if (answer.kind === "connected") {
        await enable(what, null);
        await load();
      } else setWaiting({ what, label, start: answer });
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setSaving(false);
    }
  };

  const connectService = (id: string, label: string) => start(label, { kind: "service", id }, () => connectClient.service(id));
  const connectMail = (provider: MailProvider, label: string) =>
    start(label, { kind: "mail", before: (mail?.accounts ?? []).filter((a) => a.status === "ok").map((a) => a.email) }, () => connectClient.mail(provider));
  const connectAddress = async () => {
    const address = query.trim();
    setSaving(true);
    setError(null);
    try {
      const id = await connectClient.addServer(address);
      setQuery("");
      await connectService(id, address.replace(/^https:\/\//, ""));
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setSaving(false);
    }
  };

  const address = isServerAddress(query);
  const { connected, available, lost } = connectLists(servers ?? [], botServers, address ? "" : query);
  const searching = query.trim().length > 0 && !address;
  const wanted = query.trim().toLowerCase();
  const mails = searching ? MAILS.filter(({ label }) => `${label} correo email`.toLowerCase().includes(wanted)) : MAILS;
  const accounts = mail && !mail.locked ? mail.accounts.filter(({ email }) => !searching || `${email} correo`.toLowerCase().includes(wanted)) : [];
  const nothing = mails.length + available.length === 0;
  const lostMails = mail && !mail.locked ? botMails.filter((email) => !mail.accounts.some((account) => account.email === email)) : [];
  const toggleService = (id: string) =>
    void save({ mcp_servers: botServers.includes(id) ? botServers.filter((other) => other !== id) : [...botServers, id] });
  const toggleMail = (email: string) => void save({ mail_accounts: alternarCuenta(botMails, email) });
  const blocked = saving || !bot;

  return (
    <BotPage
      title="Conectar"
      help="Lo tildado lo usa este bot. Al conectar algo nuevo, el inicio de sesión se abre en el navegador de tu PC. Lo que lee lo usa solo; lo que escribe te lo propone en la charla. Otros correos, con contraseña de aplicación, se conectan en la PC, en Cerebro → Conexiones."
    >
      <SearchField value={query} onChange={setQuery} label="Buscar o pegar una dirección" placeholder="Buscar, o pegar una dirección" style={styles.search} />

      {waiting && <WaitingNotice label={waiting.label} start={waiting.start} onCancel={() => setWaiting(null)} />}
      {error && (
        <View>
          <T accessibilityRole="alert" style={styles.error}>
            {error}
          </T>
          {(servers === null || mail === null) && <Retry onPress={() => void load()} />}
        </View>
      )}
      {locked && <T style={styles.hint}>Las conexiones están bajo llave: abrilas en la PC.</T>}
      {servers === null && !error && <T style={styles.hint}>Leyendo…</T>}

      {address && (
        <ConnectRow label={query.trim().replace(/^https:\/\//, "")} disabled={blocked} onPress={() => void connectAddress()} icon={<IconPlug size={18} color={colors.inkMuted} strokeWidth={ICON_STROKE} />} />
      )}

      {accounts.map((account) => (
        <CheckRow
          key={account.email}
          icon={<MailLogo email={account.email} />}
          label={account.email}
          mark={account.status === "reconnect" ? "Pide volver a conectar" : undefined}
          checked={botMails.includes(account.email)}
          disabled={blocked}
          onPress={() => toggleMail(account.email)}
        />
      ))}
      {!searching &&
        lostMails.map((email) => (
          <CheckRow
            key={email}
            icon={<MailLogo email={email} />}
            label={email}
            mark="Ya no está conectado"
            checked
            disabled={blocked}
            onPress={() => toggleMail(email)}
          />
        ))}
      {connected.map((server) => (
        <CheckRow
          key={server.id}
          icon={<ConnectorIcon id={server.id} />}
          label={server.label}
          checked={botServers.includes(server.id)}
          disabled={blocked}
          onPress={() => toggleService(server.id)}
        />
      ))}
      {!searching &&
        servers !== null &&
        !locked &&
        lost.map((id) => (
          <CheckRow
            key={id}
            icon={<ConnectorIcon id={id} />}
            label={servers.find((server) => server.id === id)?.label ?? id}
            mark="Ya no está conectado"
            checked
            disabled={blocked}
            onPress={() => toggleService(id)}
          />
        ))}

      {servers !== null && !nothing && !address && (
        <>
          <T style={styles.group}>Para conectar</T>
          {mails.map((provider) => (
            <ConnectRow
              key={provider.id}
              icon={<MailLogo email="" provider={provider.id} />}
              label={provider.label}
              what="Correo"
              disabled={blocked}
              onPress={() => void connectMail(provider.id, provider.label)}
            />
          ))}
          {available.map((server) => (
            <ConnectRow
              key={server.id}
              icon={<ConnectorIcon id={server.id} />}
              label={server.label}
              what={server.what}
              disabled={blocked || locked}
              onPress={() => void connectService(server.id, server.label)}
            />
          ))}
        </>
      )}
      {servers !== null && searching && nothing && connected.length + accounts.length === 0 && (
        <T style={styles.hint}>No está en la lista. Si tiene un servidor MCP, pegá su dirección (https://…).</T>
      )}
    </BotPage>
  );
}

/** Qué falta para terminar la conexión que se acaba de pedir. */
function WaitingNotice({ label, start, onCancel }: { label: string; start: ConnectStart; onCancel: () => void }) {
  const code = start.kind === "code" ? start : null;
  const openPage = async (code: string, url: string) => {
    await Clipboard.setStringAsync(code);
    await Linking.openURL(url);
  };
  return (
    <View accessibilityLiveRegion="polite" style={styles.waiting}>
      <T style={styles.waitingText}>
        {code
          ? `${label} pide este código:`
          : start.kind === "on-pc" && start.opened
            ? `Iniciá sesión en ${label}: se abrió en el navegador de tu PC.`
            : `Tu PC no pudo abrir el navegador: conectá ${label} ahí, en Cerebro → Conexiones.`}
      </T>
      {code && (
        <T selectable weight="medium" style={styles.code}>
          {code.code}
        </T>
      )}
      <View style={styles.waitingKeys}>
        {code && (
          <Pressable
            accessibilityRole="button"
            onPress={() => void openPage(code.code, code.url).catch((cause: unknown) => console.warn("Daimon: no se pudo abrir la página:", cause))}
            style={({ pressed }) => [styles.main, pressed && { opacity: 0.6 }]}
          >
            <T weight="bold" style={{ fontSize: 14, color: colors.surface }}>
              Copiar y abrir
            </T>
          </Pressable>
        )}
        <Pressable accessibilityRole="button" hitSlop={8} onPress={onCancel} style={({ pressed }) => pressed && { opacity: 0.6 }}>
          <T style={{ fontSize: 14, color: colors.inkMuted }}>Dejar de esperar</T>
        </Pressable>
      </View>
    </View>
  );
}

function CheckRow({
  icon,
  label,
  mark,
  checked,
  disabled,
  onPress,
}: {
  icon: React.ReactNode;
  label: string;
  mark?: string;
  checked: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [rowStyle, pressed && { opacity: 0.6 }]}
    >
      {icon}
      <View style={styles.text}>
        <T numberOfLines={1} style={{ fontSize: 15, color: checked ? colors.ink : colors.inkMuted }}>
          {label}
        </T>
        {mark && <T style={styles.mark}>{mark}</T>}
      </View>
      {/* Lo elegido va con relleno. */}
      <View style={[styles.box, checked && { backgroundColor: colors.ink }]}>{checked && <IconCheck size={14} color={colors.surface} strokeWidth={2.5} />}</View>
    </Pressable>
  );
}

function ConnectRow({ icon, label, what, disabled, onPress }: { icon: React.ReactNode; label: string; what?: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Conectar ${label}`}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [rowStyle, (pressed || disabled) && { opacity: 0.6 }]}
    >
      {icon}
      <View style={styles.text}>
        <T numberOfLines={1} style={{ fontSize: 15, color: colors.ink }}>
          {label}
        </T>
        {what ? (
          <T numberOfLines={1} style={styles.what}>
            {what}
          </T>
        ) : null}
      </View>
      <T style={styles.connect}>Conectar</T>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  search: { marginTop: 6, marginBottom: 6 },
  group: { fontSize: 12.5, color: colors.inkFaint, marginTop: 24, marginBottom: 2 },
  text: { flex: 1, minWidth: 0, gap: 2 },
  what: { fontSize: 12, color: colors.inkFaint },
  mark: { fontSize: 12, color: colors.danger },
  box: { width: 22, height: 22, borderRadius: 7, alignItems: "center", justifyContent: "center", backgroundColor: colors.field },
  connect: { fontSize: 13.5, color: colors.inkMuted },
  hint: { fontSize: 13.5, lineHeight: 20, color: colors.inkMuted, paddingVertical: 12 },
  error: { fontSize: 13, lineHeight: 19, color: colors.danger, paddingVertical: 8 },
  waiting: { gap: 10, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.edge },
  waitingText: { fontSize: 14, lineHeight: 20, color: colors.ink },
  code: { fontSize: 24, letterSpacing: 3, color: colors.ink },
  waitingKeys: { flexDirection: "row", alignItems: "center", gap: 16 },
  main: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: radius.key, backgroundColor: colors.ink },
});
