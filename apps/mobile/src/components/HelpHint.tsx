import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, View, type StyleProp, type TextStyle } from "react-native";
import { IconHelp } from "@tabler/icons-react-native";

import { colors, ICON_STROKE } from "../theme";
import { T } from "./ui";

/**
 * El «?» del escritorio (`HelpHint`): la explicación de una sección o de una fila no va escrita
 * debajo, sale al tocar el signo. En el teléfono se abre ahí mismo, debajo del
 * título, y se cierra con otro toque.
 */
export function HelpButton({ label, open, onPress }: { label: string; open: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Qué es «${label}»`}
      accessibilityState={{ expanded: open }}
      hitSlop={10}
      onPress={onPress}
    >
      <IconHelp size={14} color={open ? colors.inkSoft : colors.inkFaint} strokeWidth={ICON_STROKE} />
    </Pressable>
  );
}

/** El texto que abre el «?». */
export function HelpText({ children }: { children: ReactNode }) {
  return <T style={styles.text}>{children}</T>;
}

/**
 * Un título con su «?» al lado y la explicación debajo cuando se abre. Sin `help`, es sólo el título.
 */
export function HelpTitle({ title, help, style }: { title: string; help?: string; style?: StyleProp<TextStyle> }) {
  const [open, setOpen] = useState(false);
  return (
    <View>
      <View style={styles.head}>
        <T style={style}>{title}</T>
        {help ? <HelpButton label={title} open={open} onPress={() => setOpen((value) => !value)} /> : null}
      </View>
      {open && help ? <HelpText>{help}</HelpText> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: 6 },
  text: { fontSize: 12.5, lineHeight: 18, color: colors.inkMuted, marginTop: 4 },
});
