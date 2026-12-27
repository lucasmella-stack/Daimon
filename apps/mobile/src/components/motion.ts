import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Platform } from "react-native";

/**
 * El movimiento del escritorio llevado al teléfono (`apps/shell/src/index.css`): la misma curva
 * sin rebote y los mismos tiempos, para que tocar un botón se sienta igual en los dos.
 */
export const EASE_OUT = Easing.bezier(0.22, 1, 0.36, 1);

/** En la web (la vista de Expo) no hay hilo nativo para animar: se anima en JS. */
export const NATIVE_DRIVER = Platform.OS !== "web";

/** «Reducir movimiento» del sistema: con eso prendido, nada gira ni late. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => alive && setReduced(value))
      .catch((e: unknown) => console.warn("Daimon: no se pudo leer «reducir movimiento»:", e));
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return reduced;
}

/**
 * La pulsación de `.press`: al tocar encoge rápido (110 ms) y al soltar vuelve con la curva sin
 * rebote (340 ms). Un rebote pasado del tamaño hace temblar las esquinas y abarata el botón.
 */
export function usePressScale(to = 0.94) {
  const scale = useRef(new Animated.Value(1)).current;
  const run = (toValue: number, duration: number) =>
    Animated.timing(scale, { toValue, duration, easing: EASE_OUT, useNativeDriver: NATIVE_DRIVER }).start();
  return { scale, onPressIn: () => run(to, 110), onPressOut: () => run(1, 340) };
}

/**
 * La entrada de una fila de menú (`.menu-row-in`): sube 8 px y aparece, 250 ms, escalonada
 * 70 + i·38 ms como en el escritorio.
 */
export function useRowIn(index: number) {
  const progress = useRef(new Animated.Value(0)).current;
  const reduced = useReducedMotion();
  useEffect(() => {
    if (reduced) {
      progress.setValue(1);
      return;
    }
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: 250,
      delay: 70 + index * 38,
      easing: EASE_OUT,
      useNativeDriver: NATIVE_DRIVER,
    });
    animation.start();
    return () => animation.stop();
  }, [index, progress, reduced]);
  return {
    opacity: progress,
    transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }],
  };
}
