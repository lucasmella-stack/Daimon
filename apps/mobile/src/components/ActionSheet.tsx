import type { ReactNode } from "react";
import { Modal, Pressable, StyleSheet, View } from "react-native";

import { colors, radius } from "../theme";
import { T } from "./ui";

export interface SheetAction {
  key: string;
  label: string;
  /** Qué pasa al tocarla, cuando el nombre solo no alcanza. */
  help?: string;
  icon: (color: string) => ReactNode;
  /** Lo que no tiene vuelta atrás va en rojo. */
  danger?: boolean;
  onPress: () => void;
}

/**
 * Las opciones de algo (un bot, una sesión) en una hoja desde abajo: al alcance del pulgar y con
 * filas de dedo, en vez de un menú chico colgado de los tres puntos allá arriba. Se cierra tocando
 * afuera o con el atrás del teléfono.
 */
export function ActionSheet({ title, actions, onClose }: { title: string | null; actions: SheetAction[]; onClose: () => void }) {
  return (
    <Modal visible={title !== null} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Cerrar" style={styles.backdrop} onPress={onClose}>
        <View style={styles.sheet} accessibilityRole="menu">
          <T numberOfLines={1} style={styles.title}>
            {title}
          </T>
          {actions.map((action) => {
            const color = action.danger ? colors.danger : colors.inkSoft;
            return (
              <Pressable
                key={action.key}
                accessibilityRole="menuitem"
                onPress={action.onPress}
                style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.raised }]}
              >
                {action.icon(color)}
                <View style={styles.text}>
                  <T style={[styles.label, action.danger && { color: colors.danger }]}>{action.label}</T>
                  {action.help ? <T style={styles.help}>{action.help}</T> : null}
                </View>
              </Pressable>
            );
          })}
        </View>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.5)", justifyContent: "flex-end" },
  sheet: { backgroundColor: colors.surface, borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 12, paddingBottom: 28 },
  title: { fontSize: 12, color: colors.inkFaint, paddingHorizontal: 12, paddingBottom: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 52, paddingHorizontal: 12, paddingVertical: 12, borderRadius: radius.key },
  text: { flex: 1, minWidth: 0 },
  label: { fontSize: 15, color: colors.ink },
  help: { fontSize: 12, lineHeight: 17, color: colors.inkMuted },
});
