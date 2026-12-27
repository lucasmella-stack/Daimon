import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { Animated, Easing, KeyboardAvoidingView, Modal, PanResponder, Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { IconArrowLeft } from "@tabler/icons-react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { colors, ICON_STROKE } from "../theme";
import { shouldClose } from "./slidePanelSwipe";
import { KeyButton, T } from "./ui";

/**
 * Una pantalla que entra deslizándose desde la izquierda y ocupa todo: la ficha
 * de un bot, los ajustes. Se va por donde vino: con la flecha, deslizándola con
 * el dedo hacia la izquierda o con el botón de atrás del teléfono.
 *
 * `children` y `action` reciben `close`, que hace la salida animada: quien
 * guarda y cierra no corta la animación.
 */
export function SlidePanel({
  title,
  onClosed,
  action,
  children,
}: {
  title: string;
  /** Se llama cuando la pantalla ya salió del todo. */
  onClosed: () => void;
  /** Lo que va a la derecha de la barra (por ejemplo, Guardar). */
  action?: (close: () => void) => ReactNode;
  children: (close: () => void) => ReactNode;
}) {
  const { width } = useWindowDimensions();
  const x = useRef(new Animated.Value(-width)).current;
  // En la web no hay hilo nativo de animación: se anima en JS, sin el aviso de React Native.
  const native = Platform.OS !== "web";

  useEffect(() => {
    Animated.timing(x, { toValue: 0, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: native }).start();
  }, [native, x]);

  const close = useCallback(() => {
    Animated.timing(x, { toValue: -width, duration: 190, easing: Easing.in(Easing.cubic), useNativeDriver: native }).start(
      () => onClosed(),
    );
  }, [native, onClosed, width, x]);

  // Deslizar hacia la izquierda la lleva con el dedo; soltada pasado un cuarto (o con envión), se va.
  const swipe = useMemo(
    () =>
      PanResponder.create({
        // Sólo un arrastre horizontal hacia la izquierda: el desplazamiento vertical y los toques siguen siendo de lo de adentro.
        onMoveShouldSetPanResponder: (_event, g) => g.dx < -12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
        onPanResponderMove: (_event, g) => x.setValue(Math.min(0, g.dx)),
        onPanResponderRelease: (_event, g) => {
          if (shouldClose(g.dx, g.vx, width)) close();
          else Animated.spring(x, { toValue: 0, useNativeDriver: native, bounciness: 0 }).start();
        },
        onPanResponderTerminate: () => Animated.spring(x, { toValue: 0, useNativeDriver: native, bounciness: 0 }).start(),
      }),
    [close, native, width, x],
  );

  return (
    <Modal visible transparent animationType="none" onRequestClose={close} statusBarTranslucent>
      <Animated.View style={[styles.panel, { transform: [{ translateX: x }] }]} {...swipe.panHandlers}>
        <SafeAreaView style={styles.flex} edges={["top", "left", "right", "bottom"]}>
          <KeyboardAvoidingView style={styles.flex} behavior="padding">
            <View style={styles.bar}>
              <KeyButton label="Cerrar" onPress={close}>
                <IconArrowLeft size={20} color={colors.ink} strokeWidth={ICON_STROKE} />
              </KeyButton>
              <T weight="medium" numberOfLines={1} style={styles.title} accessibilityRole="header">
                {title}
              </T>
              {action?.(close)}
            </View>
            {children(close)}
          </KeyboardAvoidingView>
        </SafeAreaView>
      </Animated.View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  panel: { flex: 1, backgroundColor: colors.surface },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.edge,
  },
  title: { flex: 1, fontSize: 16 },
});
