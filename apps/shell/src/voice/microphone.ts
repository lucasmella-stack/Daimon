/**
 * Cuánto se espera a que el sistema entregue el micrófono. El 15/10/2026 WebKitGTK dejó el
 * pedido colgado para siempre (un permiso nuevo del portal) y la voz quedaba "abriendo el
 * micrófono" sin escuchar más. Con plazo, se avisa y se puede volver a intentar.
 */
export const MIC_OPEN_TIMEOUT_MS = 10_000;

/** El sistema no entregó el micrófono a tiempo. */
export class MicrophoneTimeout extends Error {}

/** Pide el micrófono con plazo; si el sistema lo entrega pasado el plazo, se suelta. */
export function openMicrophone(constraints: MediaStreamConstraints): Promise<MediaStream> {
  const request = navigator.mediaDevices.getUserMedia(constraints);
  return new Promise((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(new MicrophoneTimeout('El micrófono no contestó. Probá de nuevo; si sigue así, reiniciá Daimon.'));
    }, MIC_OPEN_TIMEOUT_MS);
    request.then(
      (stream) => {
        clearTimeout(timer);
        if (late) stream.getTracks().forEach((t) => t.stop());
        else resolve(stream);
      },
      (err: unknown) => {
        clearTimeout(timer);
        if (!late) reject(err);
      },
    );
  });
}
