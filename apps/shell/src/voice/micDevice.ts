/** Elección del micrófono. Puro: recibe la lista de dispositivos, no la pide. */

export interface MicChoice {
  /** `undefined` = el dispositivo por defecto del sistema. */
  deviceId: string | undefined;
  /**
   * Si el audio ya viene con la voz de Daimon cancelada por el sistema. Es lo
   * que decide si se puede escuchar MIENTRAS habla (interrumpirlo) o hay que
   * turnarse: sin cancelación, el micrófono lo oiría a él y se cortaría solo.
   */
  echoCancelled: boolean;
}

/**
 * Busca la fuente virtual que crea `scripts/setup-audio-aec.sh` (el módulo
 * echo-cancel de PipeWire). Su descripción es "Daimon (mic sin eco)", y así
 * aparece como `label` en el navegador.
 *
 * No es el dispositivo por defecto a propósito: el resto del sistema sigue con
 * su micrófono de siempre y sólo Daimon usa éste.
 */
export function pickMicDevice(devices: MediaDeviceInfo[]): MicChoice {
  const cancelled = devices.find(
    (device) =>
      device.kind === "audioinput" &&
      /daimon/i.test(device.label) &&
      /(sin eco|no echo|echo)/i.test(device.label),
  );
  if (cancelled) return { deviceId: cancelled.deviceId, echoCancelled: true };
  return { deviceId: undefined, echoCancelled: false };
}
