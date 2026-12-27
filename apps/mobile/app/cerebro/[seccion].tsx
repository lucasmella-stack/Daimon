import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { IconMenu2 } from "@tabler/icons-react-native";
import { useLocalSearchParams } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { ConexionesView } from "../../src/brain/ConexionesView";
import { KernelView } from "../../src/brain/KernelView";
import { MismemView } from "../../src/brain/mismem/MismemView";
import { ModelosView } from "../../src/brain/ModelosView";
import { ModulosView } from "../../src/brain/ModulosView";
import { BRAIN_SECTIONS, brainSectionOf, type BrainSection } from "../../src/brain/sections";
import { AppPanel } from "../../src/components/AppPanel";
import { KeyButton, T } from "../../src/components/ui";
import { colors, ICON_STROKE } from "../../src/theme";

function SectionBody({ section }: { section: BrainSection }) {
  switch (section) {
    case "kernel":
      return <KernelView />;
    case "mismem":
      return <MismemView />;
    case "modelos":
      return <ModelosView />;
    case "conexiones":
      return <ConexionesView />;
    case "modulos":
      return <ModulosView />;
  }
}

/**
 * Una sección del Cerebro, abierta desde el menú de la
 * pestaña Cerebro del panel: la misma barra que el resto de la app (el menú y el nombre).
 */
export default function BrainSectionScreen() {
  const { seccion } = useLocalSearchParams<{ seccion?: string }>();
  const section: BrainSection = brainSectionOf(seccion);
  const label = BRAIN_SECTIONS.find((item) => item.id === section)?.label ?? "Cerebro";
  const [panelOpen, setPanelOpen] = useState(false);
  return (
    <SafeAreaView style={styles.screen} edges={["top", "left", "right", "bottom"]}>
      <View style={styles.bar}>
        <KeyButton label="Abrir el panel" plain onPress={() => setPanelOpen(true)}>
          <IconMenu2 size={22} color={colors.ink} strokeWidth={ICON_STROKE} />
        </KeyButton>
        <T numberOfLines={1} style={styles.title} accessibilityRole="header">
          {label}
        </T>
      </View>
      <View style={styles.flex}>
        <SectionBody section={section} />
      </View>
      <AppPanel open={panelOpen} onClose={() => setPanelOpen(false)} activeBrain={section} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  flex: { flex: 1 },
  bar: { flexDirection: "row", alignItems: "center", gap: 4, paddingLeft: 8, paddingRight: 10, paddingTop: 6, paddingBottom: 4 },
  title: { flex: 1, minWidth: 0, fontSize: 14.5, lineHeight: 21, color: colors.inkQuiet },
});
