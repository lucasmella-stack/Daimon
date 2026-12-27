import { useEffect, useRef, type ReactNode } from "react";
import { Animated, Easing, Pressable, StyleSheet, Text, View, type StyleProp, type TextProps, type ViewStyle } from "react-native";
import { Image } from "expo-image";
import Svg, { G, Path } from "react-native-svg";

import { monitorSource } from "../bots/monitors";
import { eyeGlow } from "../settings/eyeStyleStore";
import { colors, font, radius } from "../theme";
import { usePressScale } from "./motion";
import { useHelpPress } from "../help/helpContext";

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** Texto con la letra de Daimon. Todo lo que se escribe en la app pasa por acá. */
export function T({ style, weight = "regular", ...rest }: TextProps & { weight?: keyof typeof font }) {
  return <Text {...rest} style={[{ color: colors.ink, fontFamily: font[weight] }, style]} />;
}

/** La cara de un bot: el monitor de frente con su carcasa y sus ojos. */
export function MonitorAvatar({ eyeStyle, shellColor, size }: { eyeStyle: string; shellColor: string; size: number }) {
  return (
    <Image
      source={monitorSource(eyeStyle, shellColor)}
      style={{ width: size, height: size }}
      contentFit="contain"
      accessible={false}
    />
  );
}

/**
 * La tecla de Daimon: el botón cuadrado de esquinas suaves de las barras (volver,
 * buscar, crear, opciones). Es la `.keycap` del shell a tamaño de dedo.
 */
export function KeyButton({
  label,
  onPress,
  children,
  size = 44,
  plain = false,
  style,
}: {
  label: string;
  onPress: () => void;
  children: ReactNode;
  size?: number;
  /** Sin fondo ni borde: un ícono suelto, como el micrófono del escritorio. */
  plain?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const press = usePressScale();
  // Con la Ayuda prendida, mantenerla apretada explica qué hace (como señalarla en el escritorio).
  const help = useHelpPress({ label, kind: "botón" });
  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      {...help}
      onPressIn={press.onPressIn}
      onPressOut={press.onPressOut}
      hitSlop={6}
      style={[styles.key, { width: size, height: size }, plain && styles.plain, style, { transform: [{ scale: press.scale }] }]}
    >
      {children}
    </AnimatedPressable>
  );
}

/** La tecla Enter del master retro-futurista, la misma que manda en el escritorio. */
export function EnterIcon({ size = 18, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={(size * 171) / 232} viewBox="0 0 232 171" fill={color}>
      <G transform="translate(0,171) scale(0.1,-0.1)">
        <Path d="M475 1090 l-250 -250 253 -252 252 -253 76 76 77 77 -118 116 c-65 64 -115 120 -111 123 4 4 307 7 674 8 367 0 673 4 680 8 9 6 12 76 12 293 l0 284 -110 0 -110 0 0 -185 0 -185 -575 0 c-316 0 -575 3 -575 8 0 4 52 59 115 122 l115 115 -72 72 c-40 40 -75 73 -78 73 -3 0 -118 -113 -255 -250z" />
      </G>
    </Svg>
  );
}

/**
 * Los ojos de Daimon en su pantalla: el botón de voz, como en el escritorio. Con `stop` (la voz
 * prendida, el monitor arriba de la caja) los dos ojos se juntan en un cuadrado: el botón de cortar
 * hecho con los ojos.
 */
export function EyesIcon({ size = 36, eyeStyle = "daimon", stop = false }: { size?: number; eyeStyle?: string; stop?: boolean }) {
  const color = eyeGlow(eyeStyle);
  const merge = useRef(new Animated.Value(stop ? 1 : 0)).current;
  useEffect(() => {
    const animation = Animated.timing(merge, { toValue: stop ? 1 : 0, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: false });
    animation.start();
    return () => animation.stop();
  }, [merge, stop]);
  // Cada ojo se ensancha hasta la mitad del cuadrado y el hueco entre los dos se cierra.
  const eye = {
    width: merge.interpolate({ inputRange: [0, 1], outputRange: [size * 0.13, size * 0.15] }),
    height: size * 0.3,
    borderRadius: merge.interpolate({ inputRange: [0, 1], outputRange: [size * 0.065, size * 0.03] }),
    backgroundColor: color,
  };
  // Juntos se pisan un poco: pegados borde con borde, el suavizado deja una raya oscura en el medio.
  const gap = merge.interpolate({ inputRange: [0, 1], outputRange: [size * 0.12, -size * 0.04] });
  return (
    <View style={[styles.eyes, { width: size, height: size }]}>
      <Animated.View style={eye} />
      <Animated.View style={[eye, { marginLeft: gap }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  key: {
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.key,
    backgroundColor: colors.keycap,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.edge,
  },
  plain: { backgroundColor: "transparent", borderWidth: 0 },
  eyes: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    backgroundColor: colors.screen,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.4)",
  },
});
