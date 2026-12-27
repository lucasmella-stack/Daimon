import { useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { IconCheck, IconChevronDown } from "@tabler/icons-react-native";

import { colors, ICON_STROKE, radius } from "../theme";
import { T } from "./ui";

/**
 * El `Segmented` del escritorio a tamaño de dedo: opciones en una tecla, la elegida con relleno
 * sólido y sin bordes (como «Por defecto / Manual» y «Local / Nube» de Agentes).
 */
export function Segmented<V extends string>({
  value,
  options,
  onChange,
  label,
  disabled = false,
}: {
  value: V;
  options: readonly { value: V; label: string }[];
  onChange: (value: V) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.segmented}>
      {options.map((option) => {
        const on = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ checked: on, disabled }}
            disabled={disabled}
            onPress={() => !on && onChange(option.value)}
            style={[styles.segment, on && styles.segmentOn]}
          >
            <T style={[styles.segmentText, on && { color: colors.ink }]}>{option.label}</T>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * El `Select` del escritorio en el teléfono: la tecla muestra lo elegido y abre la lista abajo.
 */
export function SelectKey<V extends string>({
  value,
  options,
  onChange,
  label,
  placeholder = "Elegí",
  disabled = false,
}: {
  value: V | "";
  options: readonly { value: V; label: string }[];
  onChange: (value: V) => void;
  label: string;
  placeholder?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const chosen = options.find((option) => option.value === value);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${chosen?.label ?? placeholder}`}
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={[styles.select, disabled && { opacity: 0.5 }]}
      >
        <T numberOfLines={1} style={styles.selectText}>
          {chosen?.label ?? placeholder}
        </T>
        <IconChevronDown size={14} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable accessibilityLabel="Cerrar" style={styles.backdrop} onPress={() => setOpen(false)}>
          <View style={styles.sheet}>
            <T style={styles.sheetTitle}>{label}</T>
            <ScrollView style={{ maxHeight: 420 }}>
              {options.map((option) => {
                const on = option.value === value;
                return (
                  <Pressable
                    key={option.value}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: on }}
                    onPress={() => {
                      setOpen(false);
                      if (!on) onChange(option.value);
                    }}
                    style={({ pressed }) => [styles.option, (on || pressed) && { backgroundColor: colors.raised }]}
                  >
                    <T numberOfLines={1} style={[styles.optionText, on && { color: colors.ink }]}>
                      {option.label}
                    </T>
                    {on && <IconCheck size={15} color={colors.ink} strokeWidth={ICON_STROKE} />}
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  segmented: { flexDirection: "row", backgroundColor: colors.field, borderRadius: radius.key, padding: 3, gap: 2 },
  segment: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.key - 3 },
  segmentOn: { backgroundColor: colors.keycap },
  segmentText: { fontSize: 12.5, color: colors.inkMuted },
  select: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: 200, backgroundColor: colors.field, borderRadius: radius.key, paddingHorizontal: 10, paddingVertical: 7 },
  selectText: { flexShrink: 1, fontSize: 12.5, color: colors.ink },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.5)", justifyContent: "flex-end" },
  sheet: { backgroundColor: colors.surface, borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 12, paddingBottom: 28 },
  sheetTitle: { fontSize: 12, color: colors.inkFaint, paddingHorizontal: 8, paddingBottom: 8 },
  option: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 12, paddingVertical: 12, borderRadius: radius.key },
  optionText: { flexShrink: 1, fontSize: 14, color: colors.inkSoft },
});
