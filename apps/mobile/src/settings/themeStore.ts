import { File, Paths } from "expo-file-system";

/**
 * El tema elegido, guardado en un archivo del teléfono. Se lee de forma síncrona al arrancar
 * (`themeBoot.ts`), antes de que se arme ningún estilo; por eso no va en AsyncStorage.
 */
const file = () => new File(Paths.document, "tema.json");

export function readThemeText(): string | null {
  const target = file();
  return target.exists ? target.textSync() : null;
}

export function writeThemeText(text: string): void {
  const target = file();
  if (!target.exists) target.create();
  target.write(text);
}
