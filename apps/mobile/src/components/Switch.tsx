import { useEffect, useRef } from "react";
import { Animated, Pressable, StyleSheet, View } from "react-native";

import { colors } from "../theme";

// Las medidas del escritorio (`apps/shell/src/components/ui/Switch.tsx`): pista 36×20, pulgar de 14.
const TRACK_WIDTH = 36;
const THUMB = 14;
const PADDING = 3;

/** El interruptor de Daimon, el mismo del escritorio: pista rectangular y pulgar con su muesca. */
export function Switch({ value, onChange, label, disabled = false }: { value: boolean; onChange: (value: boolean) => void; label: string; disabled?: boolean }) {
  const at = useRef(new Animated.Value(value ? 1 : 0)).current;
  useEffect(() => {
    const move = Animated.spring(at, { toValue: value ? 1 : 0, stiffness: 520, damping: 34, mass: 0.8, useNativeDriver: true });
    move.start();
    return () => move.stop();
  }, [at, value]);

  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      hitSlop={12}
      onPress={() => onChange(!value)}
      style={[styles.track, { backgroundColor: value ? colors.accent : colors.field }, disabled && { opacity: 0.4 }]}
    >
      <Animated.View
        style={[
          styles.thumb,
          { backgroundColor: value ? colors.surface : colors.inkFaint },
          { transform: [{ translateX: at.interpolate({ inputRange: [0, 1], outputRange: [0, TRACK_WIDTH - THUMB - PADDING * 2] }) }] },
        ]}
      >
        <View style={[styles.notch, { backgroundColor: value ? colors.accent : colors.field }]} />
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  track: { width: TRACK_WIDTH, height: 20, borderRadius: 6, justifyContent: "center", paddingHorizontal: PADDING - StyleSheet.hairlineWidth, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.edge },
  thumb: { width: THUMB, height: THUMB, borderRadius: 4, alignItems: "center", justifyContent: "center" },
  notch: { width: 1, height: 6, opacity: 0.7 },
});
