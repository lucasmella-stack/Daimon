import { Pressable, StyleSheet, type StyleProp, type ViewStyle } from "react-native";

import { colors, radius } from "../theme";
import { T } from "./ui";

/** «Reintentar», para lo que no se pudo leer de la PC. */
export function Retry({ onPress, style }: { onPress: () => void; style?: StyleProp<ViewStyle> }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.key, style, pressed && { opacity: 0.6 }]}>
      <T style={styles.text}>Reintentar</T>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  key: { alignSelf: "flex-start", marginVertical: 8, paddingHorizontal: 12, paddingVertical: 8, borderRadius: radius.key, backgroundColor: colors.keycap },
  text: { fontSize: 13, color: colors.ink },
});
