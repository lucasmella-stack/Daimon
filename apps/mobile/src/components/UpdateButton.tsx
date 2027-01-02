import { useEffect, useState } from "react";
import { Linking, Platform, Pressable, StyleSheet } from "react-native";
import { IconDownload } from "@tabler/icons-react-native";
import Constants from "expo-constants";

import { fetchUpdate } from "../bots/client";
import { colors, radius } from "../theme";
import { T } from "./ui";

/** Con las dos descargas: la de los teléfonos de hoy y la de 32 bits, que desde acá no se distinguen. */
const DOWNLOADS = "https://github.com/lucasmella-stack/Daimon#el-m%C3%B3vil";

/** La última que se supo: abrir el panel otra vez no hace aparecer el botón de golpe. */
let known: string | null = null;

/** Arriba de la cuenta, como en el escritorio y sólo cuando hay una versión publicada más nueva. */
export function UpdateButton() {
  const [version, setVersion] = useState(known);
  useEffect(() => {
    if (Platform.OS === "ios") return; // todavía no hay una publicada
    let alive = true;
    fetchUpdate(Constants.expoConfig?.version ?? "")
      .then((next) => {
        known = next;
        if (alive) setVersion(next);
      })
      .catch((cause: unknown) => console.warn("Daimon: no se pudo mirar si hay una versión nueva:", cause));
    return () => {
      alive = false;
    };
  }, []);

  if (!version) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint={`Baja la versión ${version}`}
      onPress={() => void Linking.openURL(DOWNLOADS).catch((cause: unknown) => console.warn("Daimon: no se pudo abrir la descarga:", cause))}
      style={({ pressed }) => [styles.button, pressed && { opacity: 0.6 }]}
    >
      <IconDownload size={17} color={colors.surface} strokeWidth={2} />
      <T weight="medium" style={styles.text}>
        Actualizar Daimon
      </T>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    height: 44,
    marginHorizontal: 12,
    marginBottom: 6,
    borderRadius: radius.key,
    backgroundColor: colors.ink,
  },
  text: { fontSize: 14, color: colors.surface },
});
