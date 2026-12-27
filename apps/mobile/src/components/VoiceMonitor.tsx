import { useEffect, useRef } from "react";
import { Animated, Easing, Pressable, StyleSheet, View } from "react-native";

import type { VoiceStage } from "../bots/useVoiceChat";
import { DEFAULT_SHELL } from "../bots/monitors";
import { useEyeStyle } from "../settings/eyeStyleStore";
import { colors } from "../theme";
import { MonitorAvatar, T } from "./ui";

/** Cómo se mueve el monitor en cada etapa: respira escuchando, se mece pensando, salta hablando. */
const MOTION: Record<Exclude<VoiceStage, "off">, { scale: number; ms: number }> = {
  listening: { scale: 1.05, ms: 900 },
  transcribing: { scale: 1.03, ms: 600 },
  thinking: { scale: 1.02, ms: 1300 },
  speaking: { scale: 1.07, ms: 260 },
};

const LABELS: Record<Exclude<VoiceStage, "off">, string> = {
  listening: "Te escucho",
  transcribing: "Pasando a texto",
  thinking: "Pensando",
  speaking: "Hablando",
};

/**
 * La voz avanzada en el teléfono, como el escritorio (`VoiceOverlay`): con la voz prendida, Daimon
 * aparece grande en el medio, arriba de la caja, y se mueve según en qué está. Tocarlo cierra la voz.
 */
export function VoiceMonitor({ stage, onClose, size = 104 }: { stage: VoiceStage; onClose: () => void; size?: number }) {
  const eyes = useEyeStyle();
  const scale = useRef(new Animated.Value(1)).current;
  const appear = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.spring(appear, { toValue: 1, stiffness: 280, damping: 22, mass: 1, useNativeDriver: true }).start();
  }, [appear]);

  useEffect(() => {
    if (stage === "off") return;
    const { scale: to, ms } = MOTION[stage];
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(scale, { toValue: to, duration: ms, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(scale, { toValue: 1, duration: ms, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
      scale.setValue(1);
    };
  }, [scale, stage]);

  if (stage === "off") return null;
  const opacity = appear;
  const enter = appear.interpolate({ inputRange: [0, 1], outputRange: [0.8, 1] });
  return (
    <View style={styles.wrap} pointerEvents="box-none">
      <Pressable accessibilityRole="button" accessibilityLabel="Cerrar modo voz" onPress={onClose} hitSlop={8}>
        <Animated.View style={{ opacity, transform: [{ scale: Animated.multiply(enter, scale) }] }}>
          <MonitorAvatar eyeStyle={eyes} shellColor={DEFAULT_SHELL} size={size} />
        </Animated.View>
      </Pressable>
      <T accessibilityLiveRegion="polite" style={styles.label}>
        {LABELS[stage]}
      </T>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: "center", paddingTop: 4, paddingBottom: 6, gap: 4 },
  label: { fontSize: 12, color: colors.inkMuted },
});
