import { useCallback, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { IconAlarm, IconBell, IconDeviceDesktop, IconDots, IconFolder, IconLock, IconPencil, IconPlug } from "@tabler/icons-react-native";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";

import { computerLabel, type ComputerStatus } from "../../src/bots/botComputer";
import { useBots } from "../../src/bots/BotsProvider";
import { botComputerClient, botsClient } from "../../src/bots/client";
import { askForNotices } from "../../src/bots/useBotNotices";
import { cuentasDelBot } from "../../src/bots/mailAccounts";
import { BotMenu } from "../../src/components/BotMenu";
import { BotPage, LinkRow, rowStyle } from "../../src/components/BotPage";
import { BotSheet } from "../../src/components/BotSheet";
import { HelpButton, HelpText } from "../../src/components/HelpHint";
import { Switch } from "../../src/components/Switch";
import { KeyButton, MonitorAvatar, T } from "../../src/components/ui";
import { colors, ICON_STROKE, radius } from "../../src/theme";

/** Cómo está su computadora, en una palabra. */
function computerState(status: ComputerStatus | null): string {
  if (!status) return "";
  if (status.state === "sin_crear") return "Sin crear";
  if (status.state === "apagada") return "Apagada";
  if (status.state === "sin_docker" || status.state === "con_problemas") return "Con problemas";
  if (status.control === "persona") return "La tenés vos";
  return computerLabel(status).text.replace("…", "");
}

/**
 * La pantalla de un bot (Lucas, 23/12, sobre una captura de Grok): quién es, lo suyo —carpeta,
 * computadora, bóveda— y cómo está configurado. Cada fila dice su estado sin tener que entrar.
 */
export default function BotHome() {
  const { bot: botParam } = useLocalSearchParams<{ bot: string }>();
  const botId = String(botParam ?? "");
  const router = useRouter();
  const bots = useBots();
  const bot = [...bots.bots, ...bots.archived].find((candidate) => candidate.id === botId) ?? null;
  const [editing, setEditing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [help, setHelp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [computer, setComputer] = useState<ComputerStatus | null>(null);
  const [active, setActive] = useState<number | null>(null);

  // Al volver de cualquiera de sus pantallas, los estados se releen.
  useFocusEffect(
    useCallback(() => {
      let alive = true;
      // Cada estado es un dato al margen: si no se puede leer, la fila queda sin él y lo cuenta su pantalla.
      botComputerClient
        .status(botId)
        .then((next) => alive && setComputer(next))
        .catch(() => alive && setComputer(null));
      botsClient
        .fetchJobs(botId)
        .then((jobs) => alive && setActive(jobs.filter((job) => job.status === "active").length))
        .catch(() => alive && setActive(null));
      return () => {
        alive = false;
      };
    }, [botId]),
  );

  if (!bot) return <BotPage title="">{bots.listError && <T style={styles.error}>{bots.listError}</T>}</BotPage>;

  const connected = cuentasDelBot(bot).length + (bot.mcp_servers?.length ?? 0);
  const params = { bot: bot.id };
  const setNotify = async (notify: boolean) => {
    if (notify) askForNotices();
    setError(await bots.updateBot(bot.id, { notify }));
  };

  return (
    <>
      <BotPage
        title=""
        action={
          <KeyButton label="Opciones" plain onPress={() => setMenuOpen(true)}>
            <IconDots size={20} color={colors.ink} strokeWidth={ICON_STROKE} />
          </KeyButton>
        }
      >
        <View style={styles.who}>
          <MonitorAvatar eyeStyle={bot.eye_style} shellColor={bot.shell_color} size={132} />
          <View style={styles.nameRow}>
            <T weight="medium" numberOfLines={2} style={styles.name}>
              {bot.name}
            </T>
            <KeyButton label={`Editar ${bot.name}`} plain onPress={() => setEditing(true)}>
              <IconPencil size={18} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
            </KeyButton>
          </View>
        </View>

        {!bot.archived && (
          <>
            <LinkRow Icon={IconFolder} label="Carpeta" onPress={() => router.push({ pathname: "/carpeta/[bot]", params })} />
            <LinkRow
              Icon={IconDeviceDesktop}
              label="Computadora"
              value={computerState(computer)}
              onPress={() => router.push({ pathname: "/escritorio/[bot]", params })}
            />
            <LinkRow Icon={IconLock} label="Bóveda" onPress={() => router.push({ pathname: "/boveda/[bot]", params })} />

            <T style={styles.group}>Configurar</T>
            <LinkRow
              Icon={IconPlug}
              label="Conectar"
              value={connected === 0 ? "Nada" : connected === 1 ? "1 conexión" : `${connected} conexiones`}
              onPress={() => router.push({ pathname: "/conectar/[bot]", params })}
            />
            <LinkRow
              Icon={IconAlarm}
              label="Programadas"
              value={active === null ? "" : active === 1 ? "1 activa" : `${active} activas`}
              onPress={() => router.push({ pathname: "/programadas/[bot]", params })}
            />
            <View style={rowStyle}>
              <IconBell size={19} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
              <View style={styles.notify}>
                <T style={styles.notifyText}>Notificaciones</T>
                <HelpButton label="Notificaciones" open={help} onPress={() => setHelp((open) => !open)} />
              </View>
              <Switch label="Notificaciones" value={bot.notify !== false} onChange={(on) => void setNotify(on)} />
            </View>
            {help && <HelpText>Te avisa cuando termina o te está esperando, en el teléfono y en la PC. Con la app cerrada, el aviso llega al volver a abrirla.</HelpText>}
          </>
        )}
        {error && (
          <T accessibilityRole="alert" style={styles.error}>
            {error}
          </T>
        )}
      </BotPage>

      <BotMenu
        bot={menuOpen ? bot : null}
        onClose={() => setMenuOpen(false)}
        onEdit={() => setEditing(true)}
        // Eliminado, tampoco queda su charla debajo: se vuelve al inicio.
        onDeleted={() => router.dismissTo("/")}
      />
      {editing && <BotSheet bot={bot} onClose={() => setEditing(false)} onSave={(changes) => bots.updateBot(bot.id, changes)} />}
    </>
  );
}

const styles = StyleSheet.create({
  who: { alignItems: "center", gap: 10, paddingBottom: 22 },
  // El hueco de la izquierda mide lo que el lápiz: así el nombre queda centrado bajo el monitor.
  nameRow: { flexDirection: "row", alignItems: "center", paddingLeft: 44 },
  name: { flexShrink: 1, fontSize: 22, lineHeight: 28, color: colors.ink, textAlign: "center" },
  group: { fontSize: 12.5, color: colors.inkFaint, marginTop: 26, marginBottom: 2 },
  notify: { flex: 1, flexDirection: "row", alignItems: "center", gap: 6 },
  notifyText: { fontSize: 15, color: colors.ink },
  error: { fontSize: 13, lineHeight: 19, color: colors.danger, paddingVertical: 10 },
});
