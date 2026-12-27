/**
 * Cómo se nombra una carpeta y cómo se escribe un tamaño, igual en el escritorio y en el teléfono.
 * Había cinco copias del tamaño (unas con punto, otras con coma, unas redondeando) y cuatro del
 * nombre de carpeta: ahora una de cada una (/optimus, 25/11).
 */

/** El nombre de la carpeta, sin la ruta entera: «tienda», no «/home/ana/Documentos/tienda». */
export function folderName(folder: string): string {
  const parts = folder.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? folder;
}

const UNITS = ["KB", "MB", "GB"] as const;

/** Un tamaño para leer: «512 B», «12,3 KB», «1,5 MB», «2,1 GB» (con coma, como se escribe acá). */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1).replace(".", ",")} ${UNITS[unit]}`;
}
