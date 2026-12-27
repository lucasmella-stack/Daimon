import { useEffect, useRef, useState } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import { thinkingEyeColor } from "@daimon/core";

import { eyeGlow } from "../settings/eyeStyleStore";
import { colors } from "../theme";
import { NATIVE_DRIVER, useReducedMotion } from "./motion";
import { T } from "./ui";

/**
 * Las frases que rotan mientras piensa, las del escritorio (`ThinkingIndicator.tsx`, fase
 * «Pensando»): la espera se hace corta si Daimon te habla como un compañero y no como una barra.
 */
const PHRASES = [
  "preparando una respuesta",
  "atando cabos",
  "buscándole la vuelta",
  "dándole una pensadita",
  "ahorita lo resuelvo",
  "dame un momentico",
  "dándole al coco",
  "al tiro te respondo",
  "masticando la idea",
  "pensando en voz baja",
  "cavilando un poco",
  "ya mero lo tengo",
];
const PHRASE_MS = 2400;

/** El color de unos ojos (el «glow» del escritorio), por su estilo: los de Daimon si no se conoce. */
export function eyeColorOf(style: string | null | undefined): string {
  return thinkingEyeColor(eyeGlow(style), colors.light);
}
const CYCLE_MS = 2400;

/**
 * Lo que se ve mientras contesta, como en el escritorio: los ojos del personaje girando y
 * cambiando de forma, el cronómetro y una frase que late. `label` (un paso concreto, «Buscando en
 * el correo…») reemplaza a la frase que rota.
 */
export function ThinkingIndicator({ eyeColor, label }: { eyeColor: string; label?: string | null }) {
  const [elapsed, setElapsed] = useState(0);
  const [index, setIndex] = useState(() => Math.floor(Math.random() * PHRASES.length));
  const pulse = useRef(new Animated.Value(1)).current;
  const reduced = useReducedMotion();

  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => setElapsed((Date.now() - started) / 1000), 100);
    const rotate = setInterval(() => setIndex((i) => i + 1), PHRASE_MS);
    return () => {
      clearInterval(timer);
      clearInterval(rotate);
    };
  }, []);

  // El `animate-pulse` del escritorio: la frase baja a media opacidad y vuelve, cada 2 s.
  useEffect(() => {
    if (reduced) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.5, duration: 1000, easing: Easing.bezier(0.4, 0, 0.6, 1), useNativeDriver: NATIVE_DRIVER }),
        Animated.timing(pulse, { toValue: 1, duration: 1000, easing: Easing.bezier(0.4, 0, 0.6, 1), useNativeDriver: NATIVE_DRIVER }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, reduced]);

  return (
    <View accessibilityRole="text" accessibilityLiveRegion="polite" accessibilityLabel={label ?? "Pensando"} style={styles.row}>
      <ThinkingEyes color={eyeColor} />
      <T weight="medium" style={styles.clock}>
        {elapsed.toFixed(1)}s
      </T>
      <Animated.Text style={{ opacity: pulse, flexShrink: 1 }}>
        <T weight="medium" style={styles.phrase}>
          {label ?? PHRASES[index % PHRASES.length]}
        </T>
      </Animated.Text>
    </View>
  );
}

/**
 * Los dos ojos girando y cambiando de forma: parpadean, se aplastan, se vuelven rombos y una raya
 * mientras el par da media vuelta. Los mismos cuadros clave que `.thinking-eye` del escritorio.
 */
export function ThinkingEyes({ color }: { color: string }) {
  const t = useRef(new Animated.Value(0)).current;
  const reduced = useReducedMotion();

  useEffect(() => {
    if (reduced) return;
    const loop = Animated.loop(
      Animated.timing(t, { toValue: 1, duration: CYCLE_MS, easing: Easing.linear, useNativeDriver: NATIVE_DRIVER }),
    );
    loop.start();
    return () => loop.stop();
  }, [reduced, t]);

  const spin = t.interpolate({ inputRange: [0, 0.25, 0.5, 0.75, 1], outputRange: ["0deg", "0deg", "90deg", "180deg", "180deg"] });
  return (
    <Animated.View style={[styles.eyes, { transform: [{ rotate: spin }] }]} aria-hidden>
      <Eye t={t} side={-1} color={color} />
      <Eye t={t} side={1} color={color} />
    </Animated.View>
  );
}

const KEYS = [0, 0.1, 0.2, 0.38, 0.56, 0.74, 0.9, 1];

function Eye({ t, side, color }: { t: Animated.Value; side: -1 | 1; color: string }) {
  const translateX = t.interpolate({ inputRange: KEYS, outputRange: [3, 3, 3, 3.5, 4, 1.5, 3, 3].map((x) => x * side) });
  const scaleY = t.interpolate({ inputRange: KEYS, outputRange: [1, 0.2, 1, 0.45, 0.42, 0.75, 1, 1] });
  const scaleX = t.interpolate({ inputRange: KEYS, outputRange: [1, 1, 1, 1, 0.9, 1, 1, 1] });
  const rotate = t.interpolate({ inputRange: KEYS, outputRange: ["0deg", "0deg", "0deg", "0deg", "45deg", "90deg", "180deg", "180deg"] });
  return <Animated.View style={[styles.eye, { backgroundColor: color, transform: [{ translateX }, { rotate }, { scaleX }, { scaleY }] }]} />;
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 2, paddingVertical: 6 },
  clock: { fontSize: 13.5, color: colors.inkMuted, fontVariant: ["tabular-nums"] },
  phrase: { fontSize: 13.5, color: colors.inkMuted },
  eyes: { width: 16, height: 16 },
  eye: { position: "absolute", left: 6, top: 3.5, width: 4, height: 9, borderRadius: 2 },
});
