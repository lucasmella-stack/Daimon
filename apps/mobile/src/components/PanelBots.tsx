import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { botTimeAgo, CREATOR_NAME, CREATOR_THREAD, type Bot } from "@daimon/core";
import { IconChevronDown, IconChevronRight, IconDots } from "@tabler/icons-react-native";

import { useBots } from "../bots/BotsProvider";
import { DEFAULT_SHELL } from "../bots/monitors";
import { useEyeStyle } from "../settings/eyeStyleStore";
import { colors, ICON_STROKE, radius } from "../theme";
import { BotMenu } from "./BotMenu";
import { BotsIcon } from "./BotsIcon";
import { MonitorAvatar, T } from "./ui";

/** Plegada o no, se recuerda mientras la app está abierta (como el escritorio, que la guarda). */
let foldedMemory = false;

/**
 * Los bots en el panel, entre Proyectos y Recientes, como la sección Bots de la barra del escritorio
 * (`BotsSidebarSection`): su encabezado pliega la lista, primero Mr. Bot Boss (con él se crean los
 * demás) y después cada bot con su monitor. A tamaño de dedo: las caras se ven bien grandes (Lucas,
 * 25/11), ya no hay barra de abajo.
 */
export function PanelBots({ onOpen }: { onOpen: (threadId: string) => void }) {
  const bots = useBots();
  const eyes = useEyeStyle();
  const [folded, setFolded] = useState(foldedMemory);
  /** El bot del que se abrieron los tres puntos. */
  const [menuFor, setMenuFor] = useState<Bot | null>(null);
  if (bots.available === false) return null;

  const toggle = () => {
    foldedMemory = !folded;
    setFolded(foldedMemory);
  };

  const creatorPreview =
    bots.drafts.length > 0
      ? `${bots.drafts.length === 1 ? "Una ficha espera" : `${bots.drafts.length} fichas esperan`} tu confirmación`
      : null;

  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Lista de bots"
        accessibilityState={{ expanded: !folded }}
        onPress={toggle}
        hitSlop={6}
        style={styles.header}
      >
        <BotsIcon size={14} color={colors.inkFaint} />
        <T style={styles.headerText}>Bots</T>
        {folded ? (
          <IconChevronRight size={13} color={colors.inkFaint} />
        ) : (
          <IconChevronDown size={13} color={colors.inkFaint} />
        )}
      </Pressable>
      {!folded && (
        <>
          <BotRow
            name={bots.creator?.name ?? CREATOR_NAME}
            eyeStyle={eyes}
            shellColor={DEFAULT_SHELL}
            note={creatorPreview}
            at=""
            unread={bots.creator?.unread ?? 0}
            onPress={() => onOpen(CREATOR_THREAD)}
          />
          {bots.bots.map((bot) => (
            <BotRow
              key={bot.id}
              name={bot.name}
              eyeStyle={bot.eye_style}
              shellColor={bot.shell_color}
              at={bot.last_at}
              unread={bot.unread ?? 0}
              onPress={() => onOpen(bot.id)}
              onMenu={() => setMenuFor(bot)}
            />
          ))}
          {bots.listError && <T style={styles.error}>{bots.listError}</T>}
        </>
      )}
      <BotMenu bot={menuFor} onClose={() => setMenuFor(null)} />
    </View>
  );
}

function BotRow({
  name,
  eyeStyle,
  shellColor,
  note = null,
  at,
  unread,
  onPress,
  onMenu,
}: {
  name: string;
  eyeStyle: string;
  shellColor: string;
  /** Una línea debajo del nombre, sólo cuando hay algo que hacer (fichas por confirmar). */
  note?: string | null;
  at: string;
  unread: number;
  onPress: () => void;
  /** Los tres puntos (y mantener apretado): archivar o eliminar. Mr. Bot Boss no los tiene. */
  onMenu?: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={unread > 0 ? `${name}, ${unread} sin leer` : name}
      onPress={onPress}
      onLongPress={onMenu}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.keycap }]}
    >
      <MonitorAvatar eyeStyle={eyeStyle} shellColor={shellColor} size={38} />
      <View style={styles.text}>
        <T weight={unread > 0 ? "medium" : "regular"} numberOfLines={1} style={[styles.name, unread > 0 && { color: colors.ink }]}>
          {name}
        </T>
        {note && (
          <T numberOfLines={1} style={styles.note}>
            {note}
          </T>
        )}
      </View>
      {/* Lo que el bot dijo solo y no se leyó: un punto del acento, como en el escritorio. */}
      {unread > 0 ? <View style={styles.dot} /> : at ? <T style={styles.time}>{botTimeAgo(at)}</T> : null}
      {onMenu && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Opciones de ${name}`}
          hitSlop={10}
          onPress={onMenu}
          style={({ pressed }) => [styles.dots, pressed && { backgroundColor: colors.keycap }]}
        >
          <IconDots size={16} color={colors.inkFaint} strokeWidth={ICON_STROKE} />
        </Pressable>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 20, paddingTop: 16, paddingBottom: 6 },
  headerText: { fontSize: 11.5, color: colors.inkFaint },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginHorizontal: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: radius.key,
  },
  text: { flex: 1, minWidth: 0, gap: 1 },
  name: { fontSize: 15, color: colors.inkSoft },
  note: { fontSize: 12, color: colors.accent },
  time: { fontSize: 11.5, color: colors.inkFaint },
  dots: { width: 28, height: 28, marginRight: -4, borderRadius: radius.key - 3, alignItems: "center", justifyContent: "center" },
  error: { fontSize: 12.5, lineHeight: 18, color: colors.danger, paddingHorizontal: 20, paddingVertical: 6 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent },
});
