import { Platform, Pressable, StyleSheet, TextInput, View, type StyleProp, type ViewStyle } from "react-native";
import { IconSearch, IconX } from "@tabler/icons-react-native";

import { colors, font, ICON_STROKE, radius } from "../theme";

/** El buscador de la app, uno solo: el del desplegable de modelos, sólido y con la lupa adentro. */
export function SearchField({
  value,
  onChange,
  label,
  placeholder,
  onFocus,
  style,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder?: string;
  onFocus?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.box, style]}>
      <IconSearch size={14} color={colors.inkFaint} strokeWidth={ICON_STROKE} />
      <TextInput
        value={value}
        onChangeText={onChange}
        onFocus={onFocus}
        placeholder={placeholder ?? label}
        placeholderTextColor={colors.inkFaint}
        accessibilityLabel={label}
        autoCorrect={false}
        autoCapitalize="none"
        style={styles.input}
      />
      {value.length > 0 && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Limpiar"
          hitSlop={10}
          onPress={() => onChange("")}
        >
          <IconX size={14} color={colors.inkFaint} strokeWidth={ICON_STROKE} />
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { flexDirection: "row", alignItems: "center", gap: 6, height: 38, paddingHorizontal: 10, borderRadius: radius.key, backgroundColor: colors.field },
  input: {
    flex: 1,
    minWidth: 0,
    height: 38,
    padding: 0,
    color: colors.ink,
    fontFamily: font.regular,
    fontSize: 13.5,
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
});
