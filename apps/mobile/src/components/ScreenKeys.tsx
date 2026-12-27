import { useState } from "react";
import { Platform, Pressable, StyleSheet, TextInput, View } from "react-native";

import { pressKey, typeText, zoom, type ScreenKey } from "../bots/screenCommands";
import { colors, font, radius } from "../theme";
import { T } from "./ui";

const KEYS: { key: ScreenKey; label: string }[] = [
  { key: "Tab", label: "Tab" },
  { key: "Backspace", label: "Borrar" },
  { key: "Enter", label: "Enter" },
];

/**
 * Con el control tomado: escribir donde está el cursor del escritorio, las teclas que no son texto, y
 * acercar para leer (de lejos, 1280 píxeles entran en el ancho del teléfono y no se lee nada).
 */
export function ScreenKeys({ onCommand }: { onCommand: (command: string) => void }) {
  const [text, setText] = useState("");
  const [near, setNear] = useState(false);

  const send = () => {
    if (text) onCommand(typeText(text));
    setText("");
  };
  const toggleZoom = () => {
    onCommand(zoom(!near));
    setNear(!near);
  };

  return (
    <View style={styles.keys}>
      <View style={styles.row}>
        <TextInput
          value={text}
          onChangeText={setText}
          onSubmitEditing={send}
          submitBehavior="submit"
          accessibilityLabel="Escribir en su pantalla"
          placeholder="Escribir en su pantalla"
          placeholderTextColor={colors.inkFaint}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          // Puede ser una clave: que el teclado de Android no la aprenda ni la sugiera.
          keyboardType={Platform.OS === "android" ? "visible-password" : "default"}
          style={styles.input}
        />
        <Pressable
          accessibilityRole="button"
          disabled={!text}
          onPress={send}
          style={[styles.send, !text && { opacity: 0.35 }]}
        >
          <T weight="bold" style={{ fontSize: 14, color: colors.surface }}>
            Escribir
          </T>
        </Pressable>
      </View>
      <View style={styles.row}>
        <Key label={near ? "Alejar" : "Acercar"} onPress={toggleZoom} />
        {KEYS.map(({ key, label }) => (
          <Key key={key} label={label} onPress={() => onCommand(pressKey(key))} />
        ))}
      </View>
    </View>
  );
}

function Key({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.key, pressed && { opacity: 0.5 }]}>
      <T weight="medium" style={{ fontSize: 13.5, color: colors.inkMuted }}>
        {label}
      </T>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  keys: { gap: 4, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: radius.key,
    backgroundColor: colors.field,
    color: colors.ink,
    fontFamily: font.regular,
    fontSize: 15,
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
  send: { justifyContent: "center", height: 44, paddingHorizontal: 14, borderRadius: radius.key, backgroundColor: colors.ink },
  key: { flex: 1, height: 44, alignItems: "center", justifyContent: "center" },
});
