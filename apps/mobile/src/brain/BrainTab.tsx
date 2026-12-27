import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { IconHelp, type Icon } from "@tabler/icons-react-native";

import { colors, ICON_STROKE, radius } from "../theme";
import { T } from "../components/ui";
import { useHelp, useHelpPress } from "../help/helpContext";
import { BrainStatus } from "./BrainStatus";
import { BRAIN_SECTIONS, type BrainSection } from "./sections";

function MenuRow({ label, Icon, on, onPress }: { label: string; Icon: Icon; on: boolean; onPress: () => void }) {
  const help = useHelpPress({ label, kind: "sección del menú", region: "Cerebro" });
  return (
    <Pressable
      accessibilityRole="menuitem"
      accessibilityState={{ selected: on }}
      onPress={onPress}
      {...help}
      style={({ pressed }) => [styles.row, (on || pressed) && styles.rowOn]}
    >
      <Icon size={18} color={on ? colors.ink : colors.inkMuted} strokeWidth={ICON_STROKE} />
      <T style={[styles.label, on && styles.labelOn]}>{label}</T>
    </Pressable>
  );
}

/**
 * La pestaña Cerebro del panel, como la del escritorio:
 * arriba el menú de sus secciones —cada una abre su pantalla—, aparte lo que se le pide a Daimon
 * (Ayuda) y abajo los bloques de estado.
 */
export function BrainTab({ active, onOpen, onHelp }: { active: BrainSection | null; onOpen: (section: BrainSection) => void; onHelp: () => void }) {
  const help = useHelp();
  return (
    <ScrollView style={styles.flex} contentContainerStyle={styles.content}>
      <View accessibilityRole="menu" style={styles.menu}>
        {BRAIN_SECTIONS.map(({ id, label, Icon }) => (
          <MenuRow key={id} label={label} Icon={Icon} on={id === active} onPress={() => onOpen(id)} />
        ))}
      </View>
      {/* Ayuda no es una sección: hace algo (explica lo que señalás). Va aparte, debajo de una línea,
          como en el escritorio. */}
      <View accessibilityLabel="Pedirle a Daimon" style={[styles.menu, styles.ask]}>
        <MenuRow label={help.on ? "Ayuda (prendida)" : "Ayuda"} Icon={IconHelp} on={help.on} onPress={onHelp} />
      </View>
      <BrainStatus />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingTop: 6, paddingBottom: 16, gap: 10 },
  menu: { paddingHorizontal: 8 },
  ask: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.edge, marginHorizontal: 8, paddingHorizontal: 0, paddingTop: 6 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, paddingVertical: 11, borderRadius: radius.key },
  // Lo elegido, con relleno sólido y sin borde, como en el escritorio.
  rowOn: { backgroundColor: colors.raised },
  label: { fontSize: 14.5, color: colors.inkSoft },
  labelOn: { color: colors.ink },
});
