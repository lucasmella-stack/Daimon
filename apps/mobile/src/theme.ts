import { themePalette, type Palette } from "@daimon/core";

/**
 * Los colores de Daimon en el teléfono: los del tema que se eligió en el escritorio (`themePalette`
 * del core, transcripción de `apps/shell/src/index.css`). Los estilos de cada pantalla se arman al
 * cargar su archivo, así que la paleta se fija una vez, antes de cargar la app (`themeBoot.ts`), y
 * cambiar de tema vuelve a cargarla (`useThemeSync`). Arranca en Oscuro, blanco y negro.
 */
export const colors = {
  surface: "",
  raised: "",
  /** La "tecla" del shell (`.keycap`): lo elegido. Su texto va en `keycapInk`. */
  keycap: "",
  keycapInk: "",
  field: "",
  ink: "",
  inkSoft: "",
  inkMuted: "",
  inkFaint: "",
  /** Entre `inkMuted` e `inkFaint`: el título de una sesión de Código, que no compite con los botones. */
  inkQuiet: "",
  edge: "",
  divider: "",
  composer: "",
  composerBorder: "",
  /**
   * El globo de lo que dice la persona: sin borde, el relleno más claro marca el límite, como los
   * bloques del Cerebro (`.deck-block` del shell: `surface-raised` + 3 % de blanco).
   */
  userBubble: "",
  /** La pantalla del monitor, para el botón de voz: siempre oscura, como el monitor. */
  screen: "#0c0c0d",
  /** Lo que falla y lo que anda (el `rose-300`/`emerald-300` del escritorio; en un tema claro, `-700`). */
  danger: "",
  ok: "",
  /** El acento del tema (`--color-accent`): el color de la interfaz, o la tinta suave sin color. */
  accent: "",
  /** Si el tema es claro: la barra de estado va con letras oscuras. */
  light: false,
};

/**
 * Los tonos del editor de Código del escritorio (`--ed-*` en `apps/shell/src/index.css`), para la
 * charla de Código del teléfono:
 * - `chatBg`: `--ed-chat-bg`, un escalón arriba del fondo.
 * - `bubble`: `--ed-bubble`, el pedido sin borde, 10 % hacia la tinta.
 * - `read`: `--ed-read`, el texto de lectura atenuado hacia el fondo.
 * - `repo`: `--color-repo-title`, el nombre del repo.
 */
export const editor = { chatBg: "", bubble: "", read: "", repo: "" };

/** Pasa una paleta a `colors` y `editor`. Sólo antes de cargar las pantallas (ver arriba). */
export function applyPalette(palette: Palette): void {
  Object.assign(colors, {
    surface: palette.surface,
    raised: palette.raised,
    keycap: palette.keycap,
    keycapInk: palette.keycapInk,
    field: palette.field,
    ink: palette.ink,
    inkSoft: palette.inkSoft,
    inkMuted: palette.inkMuted,
    inkFaint: palette.inkFaint,
    inkQuiet: palette.inkQuiet,
    edge: palette.edge,
    divider: palette.divider,
    composer: palette.composer,
    composerBorder: palette.composerBorder,
    userBubble: palette.block,
    danger: palette.light ? "#be123c" : "#fda4af",
    ok: palette.light ? "#047857" : "#6ee7b7",
    accent: palette.accent,
    light: palette.light,
  });
  Object.assign(editor, { chatBg: palette.chatBg, bubble: palette.bubble, read: palette.read, repo: palette.repo });
}

applyPalette(themePalette("dark", null));

/**
 * La letra de Daimon, como en el escritorio desde el 14/12: Manrope para leer (mensajes, listas,
 * botones, campos) y JetBrains Mono sólo para código y datos (rutas, terminal, diffs, direcciones).
 * Manrope llega como fuente variable; acá van instancias fijas (`assets/fonts`), porque Android no
 * elige el grosor dentro de una variable y caía en su valor por defecto, 200.
 */
export const font = {
  regular: "Manrope_400",
  medium: "Manrope_500",
  bold: "Manrope_700",
} as const;

/** Código y datos: lo que se lee carácter por carácter. */
export const mono = {
  regular: "JetBrainsMono_400Regular",
  medium: "JetBrainsMono_500Medium",
  bold: "JetBrainsMono_700Bold",
} as const;

/**
 * La geometría de Daimon es rectangular de esquinas suaves, no pastillas: teclas
 * de 10 (el `rounded-lg` del shell, a escala de dedo), globos y tarjetas de 12
 * (`rounded-xl`) y la caja de escribir de 14. En el escritorio la caja lleva
 * 1,6rem porque es alta; acá tiene un renglón y con ese radio quedaba ovalada.
 */
export const radius = { key: 10, card: 12, composer: 14, sheet: 20 } as const;

/** El grosor de trazo de los íconos de Tabler en todo Daimon. */
export const ICON_STROKE = 1.75;
