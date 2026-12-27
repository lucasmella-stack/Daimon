import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg";

import { EyesIcon, T } from "../components/ui";
import { HOLO_MS, MARGEN, lineasDeMarea, ordenDePixeles } from "./hologram";

/**
 * El visor y el holograma de la pantalla de conectar. Todo lo que se mueve es `transform` u
 * `opacity` con `useNativeDriver`: la animación corre en el hilo nativo y el JS queda libre.
 * Con «reducir movimiento» prendido en el teléfono no se anima nada.
 */

const CIAN = "#5EF2FF";
const VIOLETA = "#9B7BFF";
const MAGENTA = "#FF6AD5";
const BORDE = 3;
/** Largo de la estela de luz que recorre el borde, en fracción del lado. */
const ESTELA = 0.45;

export function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let vivo = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (on) => vivo && setReduce(on),
    );
    const sub = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReduce,
    );
    return () => {
      vivo = false;
      sub.remove();
    };
  }, []);
  return reduce;
}

function useLoop(ms: number, quieto: boolean): Animated.Value {
  const valor = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (quieto) return;
    const vuelta = Animated.loop(
      Animated.timing(valor, {
        toValue: 1,
        duration: ms,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    vuelta.start();
    return () => vuelta.stop();
  }, [valor, ms, quieto]);
  return valor;
}

/** Una estela holográfica (transparente → cian → violeta → magenta → transparente). */
function Estela({ largo, vertical }: { largo: number; vertical: boolean }) {
  const id = vertical ? "estela-v" : "estela-h";
  return (
    <Svg width={vertical ? BORDE : largo} height={vertical ? largo : BORDE}>
      <Defs>
        <LinearGradient
          id={id}
          x1="0"
          y1="0"
          x2={vertical ? "0" : "1"}
          y2={vertical ? "1" : "0"}
        >
          <Stop offset="0" stopColor={CIAN} stopOpacity="0" />
          <Stop offset="0.35" stopColor={CIAN} stopOpacity="1" />
          <Stop offset="0.65" stopColor={VIOLETA} stopOpacity="1" />
          <Stop offset="1" stopColor={MAGENTA} stopOpacity="0" />
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill={`url(#${id})`} />
    </Svg>
  );
}

/**
 * El borde del visor: un marco tenue con el degradé holográfico y una onda de luz que lo recorre
 * entero (arriba → derecha → abajo → izquierda) con un solo valor animado en el hilo nativo.
 */
function MarcoHolografico({ lado, quieto }: { lado: number; quieto: boolean }) {
  const t = useLoop(HOLO_MS.onda, quieto);
  const estela = lado * ESTELA;
  // Cada lado ocupa un cuarto de la vuelta. Afuera de su cuarto la estela queda quieta justo
  // fuera del carril (antes del principio o después del final) y el `overflow` la esconde.
  const tramo = (i: number, desde: number, hasta: number) =>
    t.interpolate({
      inputRange: [i / 4, (i + 1) / 4],
      outputRange: [desde, hasta],
      extrapolate: "clamp",
    });
  const bordes = [
    {
      style: { top: 0, left: 0, width: lado, height: BORDE },
      transform: [{ translateX: tramo(0, -estela, lado) }],
      vertical: false,
    },
    {
      style: { top: 0, right: 0, width: BORDE, height: lado },
      transform: [{ translateY: tramo(1, -estela, lado) }],
      vertical: true,
    },
    {
      style: { bottom: 0, left: 0, width: lado, height: BORDE },
      transform: [{ translateX: tramo(2, lado, -estela) }],
      vertical: false,
    },
    {
      style: { top: 0, left: 0, width: BORDE, height: lado },
      transform: [{ translateY: tramo(3, lado, -estela) }],
      vertical: true,
    },
  ];
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill]}>
      <Svg width={lado} height={lado} style={StyleSheet.absoluteFill}>
        <Defs>
          <LinearGradient id="marco" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor={CIAN} />
            <Stop offset="0.5" stopColor={VIOLETA} />
            <Stop offset="1" stopColor={MAGENTA} />
          </LinearGradient>
        </Defs>
        <Rect
          x={1}
          y={1}
          width={lado - 2}
          height={lado - 2}
          rx={18}
          fill="none"
          stroke="url(#marco)"
          strokeOpacity={0.35}
          strokeWidth={1.5}
        />
      </Svg>
      {!quieto &&
        bordes.map((b, i) => (
          <View key={i} style={[styles.carril, b.style]}>
            <Animated.View style={{ transform: b.transform }}>
              <Estela largo={estela} vertical={b.vertical} />
            </Animated.View>
          </View>
        ))}
    </View>
  );
}

/** La línea que barre el visor de arriba a abajo mientras se busca el código. */
function Barrido({ lado, quieto }: { lado: number; quieto: boolean }) {
  const t = useLoop(HOLO_MS.onda * 0.9, quieto);
  if (quieto) return null;
  const y = t.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: [8, lado - 8, 8],
  });
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.barrido,
        { width: lado - 24, transform: [{ translateY: y }] },
      ]}
    >
      <Estela largo={lado - 24} vertical={false} />
    </Animated.View>
  );
}

/** Daimon que se forma en el centro del visor al leer el código: se estira desde una raya y titila. */
function Holograma({ lado, quieto }: { lado: number; quieto: boolean }) {
  const forma = useRef(new Animated.Value(quieto ? 1 : 0)).current;
  const titileo = useLoop(900, quieto);
  useEffect(() => {
    if (quieto) return;
    const a = Animated.timing(forma, {
      toValue: 1,
      duration: HOLO_MS.formar,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    a.start();
    return () => a.stop();
  }, [forma, quieto]);
  const brillo = titileo.interpolate({
    inputRange: [0, 0.1, 0.15, 0.5, 1],
    outputRange: [0.9, 0.55, 0.95, 0.8, 0.9],
  });
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.centro]}>
      <Animated.View
        style={[
          styles.velo,
          {
            opacity: forma.interpolate({
              inputRange: [0, 1],
              outputRange: [0, 0.7],
            }),
          },
        ]}
      />
      <Animated.View
        accessibilityLabel="Conectando"
        style={{
          opacity: Animated.multiply(forma, brillo),
          transform: [
            {
              scaleY: forma.interpolate({
                inputRange: [0, 1],
                outputRange: [0.04, 1],
              }),
            },
            {
              scaleX: forma.interpolate({
                inputRange: [0, 0.4, 1],
                outputRange: [1.4, 1.05, 1],
              }),
            },
          ],
        }}
      >
        <View style={styles.resplandor}>
          <EyesIcon size={lado * 0.42} />
        </View>
      </Animated.View>
    </View>
  );
}

/**
 * El visor a pantalla completa: sólo la cámara, el marco holográfico y una cruz para cerrar.
 * `camara` es la vista de la cámara (la pone quien sabe leer el código).
 */
export function HoloVisor({
  camara,
  formando,
  error,
  onClose,
}: {
  camara: ReactNode;
  formando: boolean;
  error: string | null;
  onClose: () => void;
}) {
  const quieto = useReduceMotion();
  const { width, height } = useWindowDimensions();
  const lado = Math.round(Math.min(width, height) * 0.72);
  const arriba = Math.round((height - lado) / 2);
  const izquierda = Math.round((width - lado) / 2);
  const lineas = useMemo<[string[], string[]]>(
    () => [lineasDeMarea(width, height), lineasDeMarea(width, height, 2.4)],
    [width, height],
  );
  return (
    <View style={styles.pantalla}>
      {camara}
      {/* Lo de afuera del visor: cuatro franjas oscuras, cada una con la marea holográfica recortada
          a su rectángulo (sin máscaras), así el visor queda limpio. */}
      {[
        { top: 0, left: 0, width, height: arriba },
        { top: arriba + lado, left: 0, width, height: height - arriba - lado },
        { top: arriba, left: 0, width: izquierda, height: lado },
        {
          top: arriba,
          left: izquierda + lado,
          width: width - izquierda - lado,
          height: lado,
        },
      ].map((franja, i) => (
        <View key={i} pointerEvents="none" style={[styles.sombra, franja]}>
          <Marea franja={franja} lineas={lineas} quieto={quieto} />
        </View>
      ))}
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          top: arriba,
          left: izquierda,
          width: lado,
          height: lado,
        }}
      >
        <MarcoHolografico lado={lado} quieto={quieto} />
        {formando ? (
          <Holograma lado={lado} quieto={quieto} />
        ) : (
          <Barrido lado={lado} quieto={quieto} />
        )}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Cerrar el visor"
        onPress={onClose}
        hitSlop={16}
        style={styles.cerrar}
      >
        <T style={styles.cruz}>×</T>
      </Pressable>
      {error && (
        <View style={[styles.aviso, { top: arriba + lado + 24 }]}>
          <T style={styles.avisoTexto}>{error}</T>
        </View>
      )}
    </View>
  );
}

type Rectangulo = { top: number; left: number; width: number; height: number };

/**
 * La marea holográfica en azul, recortada a una franja de afuera del visor: dos capas con fases
 * distintas que se deslizan despacio en sentidos contrarios y al cruzarse dan el moiré
 * tornasolado. Cada capa dibuja sólo su pedazo (con `viewBox`) y se rasteriza una vez
 * (`renderToHardwareTextureAndroid`): lo que se mueve es la textura, en el hilo nativo.
 */
function Marea({
  franja,
  lineas,
  quieto,
}: {
  franja: Rectangulo;
  lineas: [string[], string[]];
  quieto: boolean;
}) {
  // Tres relojes con períodos que no se sincronizan: el dibujo nunca se repite igual y se ve
  // como algo vivo (pedido de Lucas: «más movimiento, más realismo»).
  const t = useLoop(HOLO_MS.onda * 2.5, quieto);
  const tb = useLoop(HOLO_MS.onda * 1.9, quieto);
  const brillo = useLoop(1700, quieto);
  const idaB = (desde: number, hasta: number) =>
    tb.interpolate({
      inputRange: [0, 0.5, 1],
      outputRange: [desde, hasta, desde],
    });
  const ida = (desde: number, hasta: number) =>
    t.interpolate({
      inputRange: [0, 0.5, 1],
      outputRange: [desde, hasta, desde],
    });
  const w = franja.width + MARGEN * 2;
  const h = franja.height + MARGEN * 2;
  const capa = (id: string, trazos: string[], opacidad: number) => (
    <Svg
      width={w}
      height={h}
      viewBox={`${franja.left - MARGEN} ${franja.top - MARGEN} ${w} ${h}`}
      style={{ opacity: opacidad }}
    >
      <Defs>
        <LinearGradient
          id={id}
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="0"
          x2={franja.left + w}
          y2={franja.top + h}
        >
          <Stop offset="0" stopColor="#67E8F9" />
          <Stop offset="0.35" stopColor="#60A5FA" />
          <Stop offset="0.65" stopColor="#38BDF8" />
          <Stop offset="1" stopColor="#818CF8" />
        </LinearGradient>
      </Defs>
      {trazos.map((d, i) => (
        <Path
          key={i}
          d={d}
          fill="none"
          stroke={`url(#${id})`}
          strokeWidth={1.3}
        />
      ))}
    </Svg>
  );
  const base = { position: "absolute" as const, top: -MARGEN, left: -MARGEN };
  return (
    <>
      <Animated.View
        renderToHardwareTextureAndroid
        style={[
          base,
          quieto
            ? null
            : {
                opacity: brillo.interpolate({
                  inputRange: [0, 0.5, 1],
                  outputRange: [0.7, 1, 0.7],
                }),
                transform: [
                  { translateX: ida(-MARGEN * 0.8, MARGEN * 0.8) },
                  { translateY: ida(-14, 14) },
                  { scale: idaB(1, 1.05) },
                ],
              },
        ]}
      >
        {capa("marea-a", lineas[0], 0.8)}
      </Animated.View>
      <Animated.View
        renderToHardwareTextureAndroid
        style={[
          base,
          quieto
            ? null
            : {
                transform: [
                  { translateX: idaB(MARGEN * 0.7, -MARGEN * 0.7) },
                  { translateY: ida(16, -16) },
                  {
                    rotate: idaB(-1.5, 1.5).interpolate({
                      inputRange: [-1.5, 1.5],
                      outputRange: ["-1.5deg", "1.5deg"],
                    }),
                  },
                ],
              },
        ]}
      >
        {capa("marea-b", lineas[1], 0.45)}
      </Animated.View>
    </>
  );
}

/** La grilla de píxeles de la apertura: columnas fijas, filas según la pantalla. */
const COLUMNAS = 11;

/**
 * La app que se forma píxel a píxel: primero los ojos de Daimon brillan en el centro; después la
 * pantalla se cubre de píxeles oscuros que se van apagando del centro hacia afuera, con desorden,
 * despacio, como si la app invadiera la pantalla. Cada píxel antes de irse titila en cian.
 * Un solo valor animado y una interpolación por píxel, todo en el hilo nativo.
 */
export function HoloApertura({ onDone }: { onDone: () => void }) {
  const quieto = useReduceMotion();
  const t = useRef(new Animated.Value(0)).current;
  const { width, height } = useWindowDimensions();
  const lado = width / COLUMNAS;
  const filas = Math.ceil(height / lado);
  const orden = useMemo(() => ordenDePixeles(COLUMNAS, filas), [filas]);
  useEffect(() => {
    const a = Animated.timing(t, {
      toValue: 1,
      duration: quieto ? HOLO_MS.sinMovimiento : HOLO_MS.abrir,
      easing: Easing.linear,
      useNativeDriver: true,
    });
    a.start(({ finished }) => finished && onDone());
    return () => a.stop();
  }, [t, quieto, onDone]);
  // Los primeros 0,2 son de los ojos; los píxeles se apagan entre 0,2 y 0,97.
  const DESDE = 0.2;
  const TRAMO = 0.62;
  const DURA = 0.15;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {orden.map((momento, i) => {
        const inicio = DESDE + momento * TRAMO;
        return (
          <Animated.View
            key={i}
            style={{
              position: "absolute",
              left: (i % COLUMNAS) * lado,
              top: Math.floor(i / COLUMNAS) * lado,
              width: lado + 0.5,
              height: lado + 0.5,
              backgroundColor: "#02060A",
              opacity: t.interpolate({
                inputRange: [0, inicio, inicio + DURA * 0.4, inicio + DURA],
                outputRange: [1, 1, 0.85, 0],
                extrapolate: "clamp",
              }),
            }}
          >
            <Animated.View
              style={{
                ...StyleSheet.absoluteFill,
                backgroundColor: CIAN,
                opacity: t.interpolate({
                  inputRange: [0, inicio, inicio + DURA * 0.4, inicio + DURA],
                  outputRange: [0, 0, 0.35, 0],
                  extrapolate: "clamp",
                }),
              }}
            />
          </Animated.View>
        );
      })}
      <View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, styles.centro]}
      >
        <Animated.View
          style={[
            styles.resplandor,
            {
              opacity: t.interpolate({
                inputRange: [0, 0.15, 0.32],
                outputRange: [1, 1, 0],
              }),
              transform: [
                {
                  scale: t.interpolate({
                    inputRange: [0, 0.15, 0.32],
                    outputRange: [1, 1.1, 1.6],
                  }),
                },
              ],
            },
          ]}
        >
          <EyesIcon size={Math.min(width, height) * 0.3} />
        </Animated.View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  pantalla: { ...StyleSheet.absoluteFill, backgroundColor: "#000" },
  sombra: {
    position: "absolute",
    overflow: "hidden",
    backgroundColor: "rgba(0,0,0,0.62)",
  },
  carril: { position: "absolute", overflow: "hidden" },
  barrido: { position: "absolute", top: 0, left: 12, opacity: 0.7 },
  centro: { alignItems: "center", justifyContent: "center" },
  velo: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "#02060A",
    borderRadius: 18,
  },
  resplandor: {
    shadowColor: CIAN,
    shadowOpacity: 0.9,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 0 },
  },
  cerrar: {
    position: "absolute",
    top: 48,
    left: 20,
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  cruz: { color: "#fff", fontSize: 30, lineHeight: 34 },
  aviso: { position: "absolute", left: 24, right: 24, alignItems: "center" },
  avisoTexto: {
    color: "#fff",
    fontSize: 14,
    lineHeight: 21,
    textAlign: "center",
  },
});
