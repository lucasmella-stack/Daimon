import { useCallback, useEffect, useRef, useState } from "react";

import { logger } from "../app/logger";
import { pickCamera } from "../app/cameraDevice";
import { grabVideoFrame } from "../app/videoFrame";

export interface CameraVisionApi {
  /** La cámara está abierta y Daimon la ve en cada turno. */
  active: boolean;
  toggle: () => Promise<void>;
  stop: () => void;
  /** Un cuadro fresco de la cámara (PNG en base64), o null si está apagada. */
  frame: () => Promise<string | null>;
}

/**
 * Que Daimon te vea: la cámara queda abierta mientras está prendida (no se vuelve a
 * pedir permiso en cada turno) y cada mensaje lleva una foto de ese momento. En la
 * computadora usa el celular si está conectado como cámara y si no la integrada
 * (`pickCamera`); en la app del celular, la del celular. El Hårband entra por acá.
 */
async function listCameras(): Promise<MediaDeviceInfo[]> {
  if (typeof navigator.mediaDevices?.enumerateDevices !== "function") return [];
  try {
    return await navigator.mediaDevices.enumerateDevices();
  } catch (err) {
    logger.warn("No se pudieron listar las cámaras; va la del sistema.", err);
    return [];
  }
}

function openCamera(deviceId: string | undefined): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    video: deviceId ? { deviceId: { exact: deviceId } } : { facingMode: "user" },
    audio: false,
  });
}

export function useCameraVision(): CameraVisionApi {
  const streamRef = useRef<MediaStream | null>(null);
  // Mientras se abre hay un hueco de `await` en el que `streamRef` todavía está vacío:
  // sin esta marca, un toque durante la apertura abriría otra cámara y la primera
  // quedaría prendida sin que nadie la pare.
  const openingRef = useRef(false);
  // Un toque mientras se abre es un pedido de apagar: al terminar, el stream recién
  // abierto se suelta en vez de quedar encendido.
  const stopWhenOpenedRef = useRef(false);
  const [active, setActive] = useState(false);

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setActive(false);
  }, []);

  // `getUserMedia` va directo en el toque: WebKit lo rechaza si no viene de un gesto.
  const toggle = useCallback(async () => {
    if (streamRef.current) {
      stop();
      return;
    }
    if (openingRef.current) {
      // Ya hay una apertura en curso: este toque no abre otra cámara, sólo pide
      // que se apague la que está por abrirse.
      stopWhenOpenedRef.current = true;
      return;
    }
    openingRef.current = true;
    stopWhenOpenedRef.current = false;
    try {
      const chosen = pickCamera(await listCameras());
      let stream = await openCamera(chosen);
      if (!chosen) {
        // Antes del primer permiso las cámaras no tienen nombre: ahora sí. Si había un
        // celular conectado, se pasa a ése.
        const phone = pickCamera(await listCameras());
        if (phone) {
          stream.getTracks().forEach((track) => track.stop());
          stream = await openCamera(phone);
        }
      }
      if (stopWhenOpenedRef.current) {
        // Se pidió apagar mientras abría: se suelta lo recién abierto y no se prende.
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      setActive(true);
      stream.getVideoTracks()[0]?.addEventListener("ended", stop);
    } catch (err) {
      logger.error("No se pudo abrir la cámara:", err);
    } finally {
      openingRef.current = false;
      stopWhenOpenedRef.current = false;
    }
  }, [stop]);

  const frame = useCallback(async () => {
    const stream = streamRef.current;
    if (!stream) return null;
    try {
      return await grabVideoFrame(stream);
    } catch (err) {
      logger.error("No se pudo sacar el cuadro de la cámara:", err);
      return null;
    }
  }, []);

  // Al desmontar se suelta: una cámara prendida sin nadie mirando es una luz encendida.
  useEffect(() => stop, [stop]);

  return { active, toggle, stop, frame };
}
