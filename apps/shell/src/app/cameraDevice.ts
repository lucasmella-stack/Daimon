/** Elección de la cámara con la que Daimon te ve. Puro: recibe la lista, no la pide. */

/** Las cámaras que vienen con la computadora: si hay otra conectada, gana la otra. */
const BUILT_IN = /integrated|built-?in|internal|facetime|integrada/i;

/**
 * Un celular conectado como cámara (DroidCam, Iriun, Camo, Continuity) o cualquier
 * cámara externa le gana a la integrada de la notebook: si la conectaste, es para
 * usarla. Sin nada conectado —o sin nombres todavía, antes del primer permiso—
 * `undefined`: la del sistema. En la app del celular hay una sola, la del celular.
 */
export function pickCamera(devices: MediaDeviceInfo[]): string | undefined {
  const external = devices.find(
    (device) => device.kind === "videoinput" && device.label !== "" && !BUILT_IN.test(device.label),
  );
  return external?.deviceId;
}
