import { useEffect, useState } from "react";
import { Platform, Pressable, StyleSheet, TextInput, View } from "react-native";
import { normalizeUrl } from "@daimon/core";
import { IconArrowLeft, IconArrowRight, IconRefresh } from "@tabler/icons-react-native";

import { T } from "../../components/ui";
import { colors, font, ICON_STROKE, mono, radius } from "../../theme";

/**
 * La barra del Navegador, la del escritorio: atrás, adelante, recargar y la dirección. Lo que se
 * escribe pasa por `normalizeUrl` del core (la misma regla que el escritorio): sin esquema es https,
 * y con espacios no es una dirección y se avisa.
 */
export function BrowserBar({
  url,
  canBack,
  canForward,
  onBack,
  onForward,
  onReload,
  onGo,
}: {
  url: string | null;
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  onGo: (url: string) => void;
}) {
  const [text, setText] = useState(url ?? "");
  const [invalid, setInvalid] = useState(false);
  useEffect(() => setText(url ?? ""), [url]);

  const go = () => {
    const next = normalizeUrl(text);
    setInvalid(next === null);
    if (next) onGo(next);
  };

  return (
    <View>
      <View style={styles.bar}>
        <Key label="Atrás" disabled={!canBack} onPress={onBack}>
          <IconArrowLeft size={17} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
        </Key>
        <Key label="Adelante" disabled={!canForward} onPress={onForward}>
          <IconArrowRight size={17} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
        </Key>
        <Key label="Recargar" disabled={!url} onPress={onReload}>
          <IconRefresh size={16} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
        </Key>
        <TextInput
          value={text}
          onChangeText={(value) => {
            setText(value);
            setInvalid(false);
          }}
          onSubmitEditing={go}
          placeholder="Escribí una dirección"
          placeholderTextColor={colors.inkFaint}
          accessibilityLabel="Dirección"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          returnKeyType="go"
          selectTextOnFocus
          style={styles.input}
        />
      </View>
      {invalid && <T style={styles.invalid}>Eso no es una dirección.</T>}
    </View>
  );
}

function Key({ label, disabled, onPress, children }: { label: string; disabled: boolean; onPress: () => void; children: React.ReactNode }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [styles.key, pressed && { backgroundColor: colors.edge }, disabled && { opacity: 0.35 }]}
    >
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", gap: 2, paddingHorizontal: 8, paddingVertical: 8 },
  key: { width: 32, height: 32, borderRadius: radius.key - 3, alignItems: "center", justifyContent: "center" },
  input: {
    flex: 1,
    height: 34,
    marginLeft: 4,
    paddingHorizontal: 10,
    borderRadius: radius.key,
    backgroundColor: colors.field,
    color: colors.ink,
    fontFamily: mono.regular,
    fontSize: 13,
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
  invalid: { fontSize: 12, color: colors.danger, paddingHorizontal: 16, paddingBottom: 6 },
});
