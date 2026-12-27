import { Pressable, StyleSheet, View } from "react-native";
import { IconX } from "@tabler/icons-react-native";

import type { QueuedMessage } from "../daimon/messageQueue";
import { colors, ICON_STROKE } from "../theme";
import { T } from "./ui";

/** Lo que espera su turno mientras Daimon contesta: se puede corregir o sacar (como el escritorio). */
export function QueuedList({
  items,
  onEdit,
  onRemove,
}: {
  items: QueuedMessage[];
  onEdit: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <View accessibilityLabel="Mensajes en cola" style={styles.list}>
      {items.map((item, index) => (
        <View key={item.id} style={[styles.row, index > 0 && styles.divider]}>
          <T style={styles.text} numberOfLines={1}>
            {item.image ? "📷 " : ""}
            {item.text || "Foto"}
          </T>
          <Pressable accessibilityRole="button" accessibilityLabel="Corregir" hitSlop={8} onPress={() => onEdit(item.id)}>
            <T style={styles.edit}>Corregir</T>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Sacar de la cola" hitSlop={8} onPress={() => onRemove(item.id)}>
            <IconX size={14} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
          </Pressable>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: 14, paddingTop: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 6 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.edge },
  text: { flex: 1, color: colors.inkSoft, fontSize: 14 },
  edit: { color: colors.inkMuted, fontSize: 13 },
});
