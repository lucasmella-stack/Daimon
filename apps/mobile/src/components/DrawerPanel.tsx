import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import {
  Animated,
  Easing,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { IconMenu2 } from "@tabler/icons-react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { colors, ICON_STROKE } from "../theme";
import { KeyButton } from "./ui";

/**
 * Lo que ocupa el panel: casi todo, pero queda una franja de charla a la vista para tocarla o
 * arrastrar desde ahí.
 */
const SHARE = 0.9;
const MAX_WIDTH = 420;
/** Cuánto hay que arrastrar (fracción del ancho) o qué tan rápido para que se cierre al soltar. */
const CLOSE_AT = 0.3;
const CLOSE_SPEED = 0.45;
/** Un golpe rápido cierra, pero no un roce: pide al menos este recorrido (fracción del ancho). */
const FLICK_MIN = 0.15;

/**
 * El panel lateral de las apps de IA: entra desde la izquierda sin tapar toda la charla, que queda
 * oscurecida a la derecha. Se cierra con el mismo botón de menú que lo abrió (en el mismo lugar),
 * tocando la charla, deslizando con el dedo hacia la izquierda o con el atrás del teléfono.
 *
 * `children` recibe `close`, que hace la salida animada: quien navega y cierra no corta la animación.
 */
export function DrawerPanel({
  onClosed,
  header,
  children,
}: {
  /** Se llama cuando el panel ya salió del todo. */
  onClosed: () => void;
  /** Lo que va en la misma línea que el botón de menú, a su derecha (las pestañas del panel). */
  header?: ReactNode;
  children: (close: () => void) => ReactNode;
}) {
  const { width: screen } = useWindowDimensions();
  const width = Math.min(Math.round(screen * SHARE), MAX_WIDTH);
  const x = useRef(new Animated.Value(-width)).current;
  // En la web no hay hilo nativo de animación: se anima en JS, sin el aviso de React Native.
  const native = Platform.OS !== "web";
  const closing = useRef(false);

  const settle = useCallback(
    (to: number, done?: () => void) => {
      Animated.timing(x, {
        toValue: to,
        duration: to === 0 ? 240 : 190,
        easing: to === 0 ? Easing.out(Easing.cubic) : Easing.in(Easing.cubic),
        useNativeDriver: native,
      }).start(({ finished }) => finished && done?.());
    },
    [native, x],
  );

  useEffect(() => {
    settle(0);
  }, [settle]);

  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    settle(-width, onClosed);
  }, [onClosed, settle, width]);

  // Arrastrar hacia la izquierda, sobre el panel o sobre la charla oscurecida: el panel sigue al
  // dedo y al soltar se cierra o vuelve. Sólo se toma un gesto claramente horizontal, así las listas
  // del panel siguen scrolleando y los toques siguen siendo toques.
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) => g.dx < -8 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
        onMoveShouldSetPanResponderCapture: (_, g) => g.dx < -12 && Math.abs(g.dx) > Math.abs(g.dy) * 2,
        onPanResponderMove: (_, g) => x.setValue(Math.max(-width, Math.min(0, g.dx))),
        onPanResponderRelease: (_, g) => {
          if (g.dx < -width * CLOSE_AT || (g.vx < -CLOSE_SPEED && g.dx < -width * FLICK_MIN)) close();
          else settle(0);
        },
        onPanResponderTerminate: () => settle(0),
        onPanResponderTerminationRequest: () => false,
      }),
    [close, settle, width, x],
  );

  const shade = x.interpolate({ inputRange: [-width, 0], outputRange: [0, 1], extrapolate: "clamp" });

  return (
    <Modal visible transparent animationType="none" onRequestClose={close} statusBarTranslucent>
      <View style={styles.flex} {...pan.panHandlers}>
        <Animated.View style={[StyleSheet.absoluteFill, styles.shade, { opacity: shade }]}>
          <Pressable style={styles.flex} accessibilityRole="button" accessibilityLabel="Cerrar el panel" onPress={close} />
        </Animated.View>
        <Animated.View style={[styles.panel, { width, transform: [{ translateX: x }] }]}>
          <SafeAreaView style={styles.flex} edges={["top", "left", "bottom"]}>
            {/* El mismo botón que lo abre, en el mismo lugar y sin borde: el menú se cierra donde se abrió. */}
            <View style={styles.bar}>
              <KeyButton label="Cerrar el panel" plain onPress={close}>
                <IconMenu2 size={22} color={colors.ink} strokeWidth={ICON_STROKE} />
              </KeyButton>
              {header}
            </View>
            {children(close)}
          </SafeAreaView>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  shade: { backgroundColor: "rgba(0,0,0,0.55)" },
  panel: { position: "absolute", top: 0, bottom: 0, left: 0, backgroundColor: colors.surface },
  // Igual que la fila flotante de la charla (`styles.float` de la pestaña Daimon).
  bar: { flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 8, paddingRight: 12, paddingTop: 6 },
});
