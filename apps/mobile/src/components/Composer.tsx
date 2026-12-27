import { useEffect, useRef, type ReactNode } from "react";
import { ActivityIndicator, Animated, Easing, Platform, Pressable, StyleSheet, TextInput, View } from "react-native";
import { IconCamera, IconCode, IconLayoutDashboard, IconMicrophone, IconPhoto, IconPlayerStopFilled, IconPlus, IconX } from "@tabler/icons-react-native";
import { Image } from "expo-image";

import { joinDictation } from "../bots/dictationPlan";
import type { DictationStage } from "../bots/useDictation";
import type { VoiceStage } from "../bots/useVoiceChat";
import type { PhotoSource } from "../bots/photo";
import { eyeAccent, eyeAccentInk, useEyeStyle } from "../settings/eyeStyleStore";
import { colors, font, ICON_STROKE, radius } from "../theme";
import { EASE_OUT, NATIVE_DRIVER, usePressScale, useReducedMotion, useRowIn } from "./motion";
import { EnterIcon, EyesIcon, KeyButton, T } from "./ui";
import { useDictationReveal } from "./useDictationReveal";

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/**
 * La caja de escribir, la misma en la charla de Daimon y en la de un bot: el `ComposerShell` del
 * escritorio a tamaño de dedo. Arriba el texto a todo lo ancho; abajo, a la izquierda lo que
 * agrega (el `+`) y a la derecha las acciones (dictar, mandar). Lo de arriba de todo (una foto
 * elegida, el menú de adjuntar) va dentro de la misma caja.
 */
export function Composer({
  draft,
  onDraftChange,
  onSubmit,
  placeholder,
  editable = true,
  above,
  leading,
  actions,
  replaceInput,
  dictating,
}: {
  draft: string;
  onDraftChange: (text: string) => void;
  onSubmit: () => void;
  placeholder: string;
  editable?: boolean;
  above?: ReactNode;
  leading?: ReactNode;
  actions?: ReactNode;
  /** En lugar del texto (la voz en curso dice en qué está). */
  replaceInput?: ReactNode;
  /**
   * Un dictado en curso (20/12): lo entendido se ve detrás de lo escrito, y la caja no se edita ni
   * manda hasta que termine (si no, el mensaje saldría sin el final de la frase).
   */
  dictating?: { stage: DictationStage; partial: string };
}) {
  const live = dictating !== undefined && dictating.stage !== "idle";
  const spoken = useDictationReveal(live ? dictating.partial : "", dictating?.stage === "transcribing");
  return (
    <View style={styles.box}>
      {above}
      {replaceInput ?? (
        <TextInput
          value={live ? joinDictation(draft, spoken) : draft}
          onChangeText={onDraftChange}
          editable={editable && !live}
          multiline
          // Un renglón hasta que haga falta más: en la web un área de texto nace de dos.
          // (`rows` existe en react-native-web; los tipos de React Native no lo declaran.)
          {...({ rows: 1 } as object)}
          placeholder={placeholder}
          placeholderTextColor={colors.inkFaint}
          accessibilityLabel={placeholder}
          style={styles.input}
          onSubmitEditing={live ? undefined : onSubmit}
          blurOnSubmit={false}
          // En la web, Enter manda y Mayús+Enter baja de renglón, como en el escritorio.
          onKeyPress={(event) => {
            const key = event.nativeEvent as unknown as { key: string; shiftKey?: boolean };
            if (Platform.OS === "web" && key.key === "Enter" && !key.shiftKey) {
              event.preventDefault();
              if (!live) onSubmit();
            }
          }}
        />
      )}
      <View style={styles.row}>
        <View style={styles.leading}>{leading}</View>
        <View style={styles.actions}>{actions}</View>
      </View>
    </View>
  );
}

/** Enviar y Detener van llenos del color de los ojos que eligió la persona, como en el escritorio. */
function useEyeKey() {
  const style = useEyeStyle();
  return { fill: eyeAccent(style, colors.light), ink: eyeAccentInk(colors.light) };
}

/** La tecla de mandar: sólida, la Enter del escritorio. */
export function SendKey({ disabled, onPress, queue = false }: { disabled: boolean; onPress: () => void; queue?: boolean }) {
  const press = usePressScale();
  const key = useEyeKey();
  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityLabel={queue ? "Dejar en cola" : "Enviar mensaje"}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      onPressIn={press.onPressIn}
      onPressOut={press.onPressOut}
      style={[styles.send, { backgroundColor: key.fill }, disabled && { opacity: 0.4 }, { transform: [{ scale: press.scale }] }]}
    >
      <EnterIcon size={18} color={key.ink} />
    </AnimatedPressable>
  );
}

/**
 * Detener, el mismo en toda la app: el `StopButton` del escritorio, un cuadrado
 * redondeado lleno en el lugar de enviar. Lo usan la charla de Daimon y Código.
 */
export function StopKey({ label, onPress }: { label: string; onPress: () => void }) {
  const press = usePressScale();
  const key = useEyeKey();
  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      onPressIn={press.onPressIn}
      onPressOut={press.onPressOut}
      style={[styles.send, { backgroundColor: key.fill }, { transform: [{ scale: press.scale }] }]}
    >
      <IconPlayerStopFilled size={14} color={key.ink} />
    </AnimatedPressable>
  );
}

const VOICE_STAGE_LABELS: Record<VoiceStage, string> = {
  off: "",
  listening: "Te escucho…",
  transcribing: "Pasando a texto…",
  thinking: "{name} está pensando…",
  speaking: "{name} está hablando…",
};

/** En lugar del texto, mientras dura la charla por voz: en qué está. Tocarlo corta, como el cuadrado. */
export function VoiceStageText({ stage, name, onPress }: { stage: VoiceStage; name: string; onPress: () => void }) {
  return (
    <Pressable accessible={false} onPress={onPress}>
      <T accessibilityLiveRegion="polite" style={styles.voiceStage}>
        {VOICE_STAGE_LABELS[stage].replace("{name}", name)}
      </T>
    </Pressable>
  );
}

/**
 * Los ojos: con la caja vacía abren la charla por voz, como en el escritorio. Con la voz prendida se
 * vuelven un cuadrado (los dos ojos juntos): tocarlo corta.
 */
export function EyesKey({ on, disabled = false, eyeStyle, onPress }: { on: boolean; disabled?: boolean; eyeStyle: string; onPress: () => void }) {
  const press = usePressScale();
  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityLabel={on ? "Cortar la voz" : "Hablar con la voz"}
      accessibilityState={{ selected: on, disabled }}
      disabled={disabled}
      onPress={onPress}
      onPressIn={press.onPressIn}
      onPressOut={press.onPressOut}
      hitSlop={10}
      style={[on && styles.eyesOn, { transform: [{ scale: press.scale }] }]}
    >
      <EyesIcon size={36} eyeStyle={eyeStyle} stop={on} />
    </AnimatedPressable>
  );
}

/**
 * El micrófono de la caja: grabando sigue siendo el micrófono, en rojo y latiendo (ni
 * cuadrado de detener ni cartel de quién escucha). Se toca de nuevo para terminar.
 */
export function MicKey({ stage, onPress }: { stage: DictationStage; onPress: () => void }) {
  const recording = stage === "recording";
  const pulse = useRef(new Animated.Value(1)).current;
  const reduced = useReducedMotion();
  useEffect(() => {
    if (!recording || reduced) return;
    const beat = (toValue: number) =>
      Animated.timing(pulse, { toValue, duration: 700, easing: Easing.inOut(Easing.ease), useNativeDriver: NATIVE_DRIVER });
    const loop = Animated.loop(Animated.sequence([beat(0.4), beat(1)]));
    loop.start();
    return () => {
      loop.stop();
      pulse.setValue(1);
    };
  }, [recording, reduced, pulse]);
  return (
    <KeyButton label={recording ? "Terminar de dictar" : "Dictar mensaje"} size={36} plain onPress={onPress}>
      {stage === "transcribing" ? (
        <ActivityIndicator size="small" color={colors.inkMuted} />
      ) : (
        <Animated.View style={{ opacity: pulse }}>
          <IconMicrophone size={20} color={recording ? colors.danger : colors.inkMuted} strokeWidth={ICON_STROKE} />
        </Animated.View>
      )}
    </KeyButton>
  );
}

/** El `+` del escritorio: redondo, sin caja, y al abrir gira 45° hasta ser una cruz. */
export function AttachButton({ open, onPress, label = "Adjuntar una foto" }: { open: boolean; onPress: () => void; label?: string }) {
  const press = usePressScale();
  const turn = useRef(new Animated.Value(open ? 1 : 0)).current;
  const reduced = useReducedMotion();
  useEffect(() => {
    const target = open && !reduced ? 1 : 0;
    const animation = Animated.timing(turn, { toValue: target, duration: 220, easing: EASE_OUT, useNativeDriver: NATIVE_DRIVER });
    animation.start();
    return () => animation.stop();
  }, [open, reduced, turn]);
  const rotate = turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "45deg"] });
  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open }}
      onPress={onPress}
      onPressIn={press.onPressIn}
      onPressOut={press.onPressOut}
      hitSlop={6}
      style={[styles.round, open && { backgroundColor: colors.edge }, { transform: [{ scale: press.scale }] }]}
    >
      <Animated.View style={{ transform: [{ rotate }] }}>
        <IconPlus size={21} color={open ? colors.inkSoft : colors.inkMuted} strokeWidth={ICON_STROKE} />
      </Animated.View>
    </AnimatedPressable>
  );
}

/**
 * El menú del `+`: la foto y, en la charla de Daimon, crear en el canvas o abrir el agente de código
 * (los nombres del escritorio, `CreationMenu`). Las filas entran escalonadas.
 */
export function AttachMenu({
  onPick,
  onCanvas,
  onCode,
}: {
  onPick: (source: PhotoSource) => void;
  onCanvas?: () => void;
  onCode?: () => void;
}) {
  return (
    <View style={styles.menu} accessibilityRole="menu">
      <MenuRow index={0} label="Galería" onPress={() => onPick("library")}>
        <IconPhoto size={18} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
      </MenuRow>
      <MenuRow index={1} label="Cámara" onPress={() => onPick("camera")}>
        <IconCamera size={18} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
      </MenuRow>
      {onCanvas && (
        <MenuRow index={2} label="Crear en el canvas" onPress={onCanvas}>
          <IconLayoutDashboard size={18} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
        </MenuRow>
      )}
      {onCode && (
        <MenuRow index={3} label="Agente de código" onPress={onCode}>
          <IconCode size={18} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
        </MenuRow>
      )}
    </View>
  );
}

function MenuRow({ index, label, onPress, children }: { index: number; label: string; onPress: () => void; children: ReactNode }) {
  const rowIn = useRowIn(index);
  return (
    <Animated.View style={rowIn}>
      <Pressable
        accessibilityRole="menuitem"
        onPress={onPress}
        style={({ pressed }) => [styles.menuRow, pressed && { backgroundColor: colors.keycap }]}
      >
        {children}
        <T style={{ fontSize: 15 }}>{label}</T>
      </Pressable>
    </Animated.View>
  );
}

/** La foto elegida, dentro de la caja y arriba del texto, con su cruz para sacarla. */
export function PhotoChip({ uri, onRemove }: { uri: string; onRemove: () => void }) {
  return (
    <View style={styles.photo}>
      <Image source={{ uri }} style={styles.photoThumb} contentFit="cover" accessibilityLabel="Foto para mandar" />
      <Pressable accessibilityRole="button" accessibilityLabel="Quitar la foto" hitSlop={8} onPress={onRemove} style={styles.photoRemove}>
        <IconX size={12} color={colors.surface} strokeWidth={2.5} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  // La caja del escritorio: redondeada, con borde apenas y la sombra que la despega del fondo.
  box: {
    gap: 6,
    paddingHorizontal: 10,
    paddingTop: 10,
    paddingBottom: 8,
    borderRadius: 22,
    backgroundColor: colors.composer,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.composerBorder,
    shadowColor: "#000",
    shadowOpacity: 0.14,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 8 },
    elevation: 6,
  },
  input: {
    minHeight: 30,
    maxHeight: 132,
    paddingHorizontal: 6,
    paddingVertical: 4,
    color: colors.inkSoft,
    fontFamily: font.regular,
    fontSize: 15,
    lineHeight: 22,
    // En la web el campo trae su propio borde de foco; acá el foco lo marca la caja.
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
  row: { flexDirection: "row", alignItems: "center", gap: 6 },
  leading: { flexDirection: "row", alignItems: "center", gap: 6 },
  // Lo que cede si falta lugar es el selector de modelo (trunca su texto); los botones no.
  actions: { marginLeft: "auto", flexShrink: 1, minWidth: 0, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6 },
  voiceStage: { minHeight: 30, paddingHorizontal: 6, paddingVertical: 4, fontSize: 15, lineHeight: 22, color: colors.inkMuted },
  eyesOn: { borderRadius: 8, backgroundColor: colors.keycap },
  round: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  send: {
    width: 36,
    height: 36,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.ink,
  },
  menu: {
    alignSelf: "flex-start",
    minWidth: 170,
    borderRadius: radius.card,
    backgroundColor: colors.raised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
    padding: 5,
  },
  menuRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: radius.key - 2,
  },
  photo: { alignSelf: "flex-start", marginLeft: 4 },
  photoThumb: { width: 64, height: 64, borderRadius: radius.key },
  photoRemove: {
    position: "absolute",
    top: -6,
    right: -6,
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.ink,
  },
});
