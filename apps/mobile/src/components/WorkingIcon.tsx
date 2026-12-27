import { useEffect, useRef } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { WORKING_ICON_MOTION, WORKING_ICON_STEPS, workingIconDelay } from "@daimon/core";

import { NATIVE_DRIVER, useReducedMotion } from "./motion";

/**
 * «Trabajando», en toda la app: el ícono de Bots como un secuenciador, sus nueve puntos
 * encendiéndose de a uno, subiendo: la columna de la izquierda de abajo hacia arriba (1, 2, 3), después
 * la del medio y al final la de la derecha. La secuencia y los tiempos son los del escritorio (`WORKING_ICON_*` del core). Cada
 * punto es su propia capa, así lo mueve el hilo nativo. Con «reducir movimiento» queda quieto y entero.
 */
export function WorkingIcon({ size = 15, color, label = "Trabajando" }: { size?: number; color: string; label?: string }) {
  const reduced = useReducedMotion();
  const phases = useRef(WORKING_ICON_STEPS.map(() => new Animated.Value(0))).current;
  const { cycleMs, rest, on, rise, fade } = WORKING_ICON_MOTION;

  useEffect(() => {
    if (reduced) return;
    const loops = phases.map((phase, index) =>
      Animated.sequence([
        Animated.delay(workingIconDelay(index)),
        Animated.loop(Animated.timing(phase, { toValue: 1, duration: cycleMs, easing: Easing.linear, useNativeDriver: NATIVE_DRIVER })),
      ]),
    );
    loops.forEach((loop) => loop.start());
    return () => loops.forEach((loop) => loop.stop());
  }, [cycleMs, phases, reduced]);

  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} style={{ width: size, height: size }}>
      {WORKING_ICON_STEPS.map(({ cx, cy, r }, index) => {
        const opacity = reduced
          ? 1
          : phases[index]!.interpolate({ inputRange: [0, rise, fade, 1], outputRange: [rest, on, rest, rest] });
        return (
          <Animated.View key={`${cx}-${cy}`} pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity }]}>
            <Svg width={size} height={size} viewBox="0 0 24 24">
              <Circle cx={cx} cy={cy} r={r} stroke={color} strokeWidth={2} fill="none" />
            </Svg>
          </Animated.View>
        );
      })}
    </View>
  );
}
