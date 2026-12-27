/**
 * Un cuadro de un MediaStream de video ya vivo (pantalla o cámara), en PNG base64.
 * Sin volver a pedir permiso: el stream ya está abierto.
 */
export async function grabVideoFrame(stream: MediaStream): Promise<string | null> {
  const video = document.createElement("video");
  video.srcObject = stream;
  await video.play();
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0);
  return canvas.toDataURL("image/png").split(",")[1] ?? null;
}
