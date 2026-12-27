import { THEME_OPTIONS, type PaletteTheme } from '@daimon/core';

/**
 * Temas y fuente de la interfaz. Los ids viajan tal cual a `data-theme` /
 * `data-font` en <html> y a los bloques `:root[data-theme="…"]` de index.css,
 * así que agregar un filtro es: un id en `THEME_OPTIONS` del core, su paleta en el CSS y la misma
 * en `palette.ts` del core, que pinta el teléfono (`palette.mirror.test.ts` controla las dos).
 */

/** Filtros de Monokai Pro; `monokai` es el filtro por defecto (settings viejos lo tienen guardado así). */
export const MONOKAI_THEME_IDS = [
  'monokai',
  'monokai-classic',
  'monokai-machine',
  'monokai-octagon',
  'monokai-ristretto',
  'monokai-spectrum',
  'monokai-light',
] as const;

export type MonokaiTheme = (typeof MONOKAI_THEME_IDS)[number];
/** Los ids de tema son los del core (`PALETTE_THEME_IDS`): uno solo para la PC y el teléfono. */
export type EditorTheme = PaletteTheme;
/** Lo que se guarda en settings: un tema explícito o `auto` (sigue la franja nocturna). */
export type EditorThemeSetting = EditorTheme | 'auto';

/** La lista de temas vive en el core: el teléfono la muestra y pinta su paleta (`palette.ts`). */
export { THEME_OPTIONS, type ThemeOption } from '@daimon/core';

const EDITOR_THEME_SETTINGS = new Set<string>(['auto', ...THEME_OPTIONS.map((o) => o.id)]);

export function isEditorThemeSetting(value: unknown): value is EditorThemeSetting {
  return typeof value === 'string' && EDITOR_THEME_SETTINGS.has(value);
}

/** Fuente de la UI (cuerpo y títulos). El código (`--font-mono`) queda siempre monospace. */
export const UI_FONT_OPTIONS = [
  // La de Daimon: sans y un punto más grande para leer listas y mensajes,
  // JetBrains Mono sólo en títulos y datos.
  { id: 'daimon', label: 'Daimon (sans, títulos mono)' },
  { id: 'jetbrains', label: 'JetBrains Mono' },
  { id: 'manrope', label: 'Manrope' },
  { id: 'space-grotesk', label: 'Space Grotesk' },
  { id: 'system-mono', label: 'Monospace del sistema' },
  { id: 'system', label: 'Sans del sistema' },
] as const;

export type UiFont = (typeof UI_FONT_OPTIONS)[number]['id'];
export const DEFAULT_UI_FONT: UiFont = 'daimon';

const UI_FONTS = new Set<string>(UI_FONT_OPTIONS.map((o) => o.id));

export function isUiFont(value: unknown): value is UiFont {
  return typeof value === 'string' && UI_FONTS.has(value);
}

/** Los temas claros; el resto (Oscuro y los Monokai salvo Light) son oscuros. */
export function isLightTheme(theme: EditorTheme): boolean {
  return theme === 'light' || theme === 'auro' || theme === 'monokai-light';
}

/** Los temas que tienen su par claro/oscuro propio: el botón los alterna sin salir del skin. */
const SURFACE_PAIRS: Partial<Record<EditorTheme, EditorTheme>> = {
  auro: 'auro-dark',
  'auro-dark': 'auro',
};

/**
 * El botón "modo claro/oscuro" (barra, anillo de compartir, pantallita): Auro
 * alterna con Auro oscuro; el resto, de un tema claro a Oscuro y de uno oscuro
 * a Claro. Antes cada lugar hacía `tema === 'light' ? 'dark' : 'light'`, así
 * que desde Auro o Monokai Light el botón "Modo oscuro" llevaba a Claro.
 */
export function toggledSurfaceTheme(theme: EditorThemeSetting): EditorTheme {
  if (theme === 'auto') return 'light';
  return SURFACE_PAIRS[theme] ?? (isLightTheme(theme) ? 'dark' : 'light');
}

/** Un solo lugar que cuelga tema y fuente del root: la app y la ventana del editor lo comparten. */
export function applyRootTheme(root: HTMLElement, theme: EditorTheme, font: UiFont): void {
  root.setAttribute('data-theme', theme);
  root.setAttribute('data-font', font);
}

/**
 * El color de la interfaz sobre el root: `null` es blanco y negro (index.css vuelve a
 * los grises originales). Lo comparten la app y la pantallita.
 */
export function applyUiTint(root: HTMLElement, accentHue: number | null): void {
  if (accentHue === null) {
    root.setAttribute('data-ui-tint', 'none');
    root.style.removeProperty('--accent-hue');
    return;
  }
  root.removeAttribute('data-ui-tint');
  root.style.setProperty('--accent-hue', String(accentHue));
}
