import { useState, type ReactNode } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { IconChevronLeft, IconChevronRight, type Icon } from "@tabler/icons-react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { colors, ICON_STROKE } from "../theme";
import { HelpButton, HelpText } from "./HelpHint";
import { KeyButton, T } from "./ui";

/** Una pantalla de un bot: la barra con volver, el título con su «?» y, a la derecha, lo que haga falta. */
export function BotPage({ title, help, action, children }: { title: string; help?: string; action?: ReactNode; children: ReactNode }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  return (
    <SafeAreaView style={styles.screen} edges={["top", "left", "right", "bottom"]}>
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <View style={styles.bar}>
          <KeyButton label="Volver" plain onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}>
            <IconChevronLeft size={22} color={colors.ink} strokeWidth={ICON_STROKE} />
          </KeyButton>
          <View style={styles.head}>
            <T weight="medium" numberOfLines={1} style={styles.title}>
              {title}
            </T>
            {help && <HelpButton label={title} open={open} onPress={() => setOpen((current) => !current)} />}
          </View>
          {action}
        </View>
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          {open && help && <HelpText>{help}</HelpText>}
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

/** Una fila que lleva a otra pantalla: el nombre a la izquierda y cómo está a la derecha. */
export function LinkRow({ Icon, label, value, onPress }: { Icon: Icon; label: string; value?: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={value ? `${label}: ${value}` : label}
      onPress={onPress}
      style={({ pressed }) => [rowStyle, pressed && { opacity: 0.6 }]}
    >
      <Icon size={19} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
      <T style={styles.label}>{label}</T>
      {value ? (
        <T numberOfLines={1} style={styles.value}>
          {value}
        </T>
      ) : null}
      <IconChevronRight size={16} color={colors.inkFaint} strokeWidth={ICON_STROKE} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  flex: { flex: 1 },
  bar: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 10 },
  head: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 },
  title: { flexShrink: 1, fontSize: 15.5, color: colors.ink },
  body: { paddingHorizontal: 20, paddingBottom: 36 },
  // Separadas por una línea, sin tarjeta.
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 54,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.edge,
  },
  label: { flexGrow: 1, fontSize: 15, color: colors.ink },
  value: { flexShrink: 1, fontSize: 13.5, color: colors.inkMuted },
});

/** El renglón de estas pantallas, para las filas que no llevan a otra. */
export const rowStyle = styles.row;
