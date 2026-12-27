/** En la vista web del teléfono, el tema va en el almacenamiento del navegador (ver `themeStore.ts`). */
const KEY = "daimon.tema";

export function readThemeText(): string | null {
  // Con el almacenamiento bloqueado, leerlo tira: sin tema guardado.
  try {
    return globalThis.localStorage?.getItem(KEY) ?? null;
  } catch {
    return null;
  }
}

export function writeThemeText(text: string): void {
  globalThis.localStorage?.setItem(KEY, text);
}
