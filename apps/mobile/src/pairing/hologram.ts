/**
 * Las fases de la pantalla de conectar: el visor con su borde holográfico, el holograma de Daimon
 * que se forma al leer el código, y la app que se abre del centro hacia afuera. Todo se anima con
 * transformaciones y opacidad en el hilo nativo (`useNativeDriver`): el JS no trabaja por cuadro.
 */
export type HoloPhase = "visor" | "formando" | "abriendo" | "listo";
export type HoloEvent = "leido" | "conectado" | "fallo" | "fin";

const PASOS: Record<HoloPhase, Partial<Record<HoloEvent, HoloPhase>>> = {
  visor: { leido: "formando" },
  formando: { conectado: "abriendo", fallo: "visor" },
  abriendo: { fin: "listo" },
  listo: {},
};

/** Un evento que no corresponde a la fase no la mueve: la cámara lee el mismo código muchas veces. */
export function holoStep(fase: HoloPhase, evento: HoloEvent): HoloPhase {
  return PASOS[fase][evento] ?? fase;
}

/** Duraciones (ms). Con «reducir movimiento» prendido en el teléfono no se anima nada. */
export const HOLO_MS = {
  /** Una vuelta de la onda alrededor del visor. */
  onda: 2400,
  /** El holograma de Daimon aparece mientras se conecta (mínimo, aunque la conexión tarde menos). */
  formar: 700,
  /**
   * Los ojos de Daimon brillan y la app se va formando píxel a píxel, del centro hacia afuera,
   * despacio, como si invadiera la pantalla (pedido de Lucas: «no súper rápido»).
   */
  abrir: 1900,
  sinMovimiento: 0,
} as const;

/** Lo que la marea sobra de cada lado para poder moverse sin que se vea su borde. */
export const MARGEN = 48;
/** Separación entre líneas de la marea, en puntos. */
const PASO = 13;

/**
 * Las líneas de la marea holográfica (como un mármol tornasolado): líneas horizontales deformadas
 * por varias ondas que dependen de la altura, así se curvan, se juntan y se abren como un líquido.
 * `fase` cambia el dibujo: la segunda capa usa otra fase y al cruzarse forman el moiré.
 * Se calculan una vez por tamaño de pantalla.
 */
export function lineasDeMarea(ancho: number, alto: number, fase = 0): string[] {
  const lineas: string[] = [];
  for (let y0 = -PASO * 5; y0 <= alto + PASO * 5; y0 += PASO) {
    let d = "";
    for (let x = -MARGEN; x <= ancho + MARGEN; x += 10) {
      const u = x / ancho;
      const v = y0 / alto;
      // Una onda deforma la entrada de la otra (warping): eso da los remolinos del mármol.
      const giro =
        Math.sin(u * 5.3 + v * 7.1 + fase) +
        0.6 * Math.sin(v * 11.0 - u * 3.7 - fase);
      const y =
        y0 +
        24 * Math.sin(u * 6.0 + v * 9.0 + giro * 1.6 + fase) +
        16 * Math.sin(u * 3.1 - v * 13.0 + 1.3 - fase * 0.7) +
        40 *
          Math.sin(v * 5.0 + Math.sin(u * 4.2 + v * 6.0 + giro + fase) * 2.4);
      d += `${x === -MARGEN ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    lineas.push(d);
  }
  return lineas;
}

/**
 * En qué momento (0 a 1 del tramo de los píxeles) aparece cada píxel de una grilla de
 * `columnas` × `filas`, en orden de filas. Del centro hacia afuera, con un desorden fijo (un
 * hash, no `Math.random`) para que parezca que la app invade la pantalla y no un círculo prolijo.
 */
export function ordenDePixeles(columnas: number, filas: number): number[] {
  const cx = (columnas - 1) / 2;
  const cy = (filas - 1) / 2;
  const lejos = Math.hypot(cx / columnas, cy / filas) || 1;
  const orden: number[] = [];
  for (let f = 0; f < filas; f++) {
    for (let c = 0; c < columnas; c++) {
      const distancia =
        Math.hypot((c - cx) / columnas, (f - cy) / filas) / lejos;
      const ruido =
        Math.abs(Math.sin(c * 12.9898 + f * 78.233) * 43758.5453) % 1;
      orden.push(Math.min(1, distancia * 0.7 + ruido * 0.3));
    }
  }
  return orden;
}
