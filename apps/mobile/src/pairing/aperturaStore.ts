import { File, Paths } from "expo-file-system";

/** La apertura que quedó para después de recargar por el tema (ver `etapas.ts`). */
const file = () => new File(Paths.document, "apertura-pendiente");

export function anotarApertura(): void {
  const target = file();
  if (!target.exists) target.create();
}

/** Si había una apertura anotada, la borra y avisa: se ve una sola vez. */
export function tomarApertura(): boolean {
  try {
    const target = file();
    if (!target.exists) return false;
    target.delete();
    return true;
  } catch (cause) {
    console.warn("Daimon: no se pudo leer la apertura anotada:", cause);
    return false;
  }
}
