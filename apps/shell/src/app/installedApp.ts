/**
 * Si esta ventana es la app instalada: es la única que recibe sus puertos (`desktop-ports.d.ts`).
 * Ahí la carpeta de Daimon es el programa, no un proyecto de la persona.
 */
export const isInstalledApp = (): boolean => window.__DAIMON_PORTS__ !== undefined;
