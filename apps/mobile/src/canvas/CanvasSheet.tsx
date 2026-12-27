import { useMemo, useState } from "react";
import { Modal, StyleSheet, View } from "react-native";
import type { ArtifactData } from "@daimon/core";
import { IconRefresh, IconX } from "@tabler/icons-react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { KeyButton, T } from "../components/ui";
import { WebView } from "../components/webView";
import { colors, ICON_STROKE } from "../theme";
import { canvasMayLoad, canvasPage } from "./canvasPage";

/** El prototipo que hizo Daimon, a pantalla entera: el canvas del escritorio a tamaño de teléfono. */
export function CanvasSheet({ artifact, onClose }: { artifact: ArtifactData | null; onClose: () => void }) {
  return (
    <Modal visible={artifact !== null} animationType="slide" onRequestClose={onClose}>
      {artifact && <Sheet key={artifact.id} artifact={artifact} onClose={onClose} />}
    </Modal>
  );
}

function Sheet({ artifact, onClose }: { artifact: ArtifactData; onClose: () => void }) {
  // Recargar vuelve a armar la ventana: el prototipo arranca de cero.
  const [round, setRound] = useState(0);
  const html = useMemo(() => canvasPage(artifact), [artifact]);
  return (
    <SafeAreaView style={styles.screen} edges={["top", "left", "right", "bottom"]}>
      <View style={styles.bar}>
        <KeyButton label="Cerrar el canvas" plain onPress={onClose}>
          <IconX size={20} color={colors.ink} strokeWidth={ICON_STROKE} />
        </KeyButton>
        <T weight="medium" numberOfLines={1} style={styles.title}>
          {artifact.title}
        </T>
        <KeyButton label="Empezar de nuevo" plain onPress={() => setRound((n) => n + 1)}>
          <IconRefresh size={19} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
        </KeyButton>
      </View>
      <WebView
        key={round}
        source={{ html }}
        originWhitelist={["*"]}
        onShouldStartLoadWithRequest={(request) => canvasMayLoad(request.url)}
        setSupportMultipleWindows={false}
        // Sin cookies ni archivos del teléfono: el prototipo es HTML que escribió el modelo.
        incognito
        allowFileAccess={false}
        style={styles.web}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  bar: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, paddingVertical: 4 },
  title: { flex: 1, fontSize: 15, textAlign: "center" },
  web: { flex: 1, backgroundColor: "#ffffff" },
});
