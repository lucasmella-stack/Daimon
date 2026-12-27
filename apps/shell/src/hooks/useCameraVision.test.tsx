// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { useCameraVision } from "./useCameraVision";

const FRAME = "Y2FtYXJh"; // "camara"

function mockCamera() {
  const stop = vi.fn();
  const ended: Array<() => void> = [];
  const track = { stop, addEventListener: (event: string, cb: () => void) => event === "ended" && ended.push(cb) };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream;
  const getUserMedia = vi.fn(async () => stream);
  vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia } });
  vi.spyOn(HTMLVideoElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(`data:image/png;base64,${FRAME}`);
  return { getUserMedia, stop, fireEnded: () => ended.forEach((cb) => cb()) };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useCameraVision: que Daimon te vea por la cámara", () => {
  it("prenderla pide sólo video y queda activa; apagada no hay cuadro", async () => {
    const { getUserMedia } = mockCamera();
    const { result } = renderHook(() => useCameraVision());
    expect(await result.current.frame()).toBeNull();

    await act(async () => {
      await result.current.toggle();
    });
    expect(getUserMedia).toHaveBeenCalledWith({ video: { facingMode: "user" }, audio: false });
    expect(result.current.active).toBe(true);
    expect(await result.current.frame()).toBe(FRAME);
  });

  it("el segundo toque la apaga y suelta la cámara", async () => {
    const { getUserMedia, stop } = mockCamera();
    const { result } = renderHook(() => useCameraVision());
    await act(async () => {
      await result.current.toggle();
    });
    await act(async () => {
      await result.current.toggle();
    });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalled();
    expect(result.current.active).toBe(false);
  });

  it("dos toques seguidos mientras abre: una sola cámara y el stream recién abierto se apaga", async () => {
    // `listCameras` y `getUserMedia` asíncronos: el segundo toque entra mientras
    // el primero todavía está abriendo (no se espera al primero antes del segundo).
    const stop = vi.fn();
    const ended: Array<() => void> = [];
    const track = { stop, addEventListener: (event: string, cb: () => void) => event === "ended" && ended.push(cb) };
    const stream = { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream;
    const getUserMedia = vi.fn(async () => stream);
    const enumerateDevices = vi.fn(async () => []);
    vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia, enumerateDevices } });
    const { result } = renderHook(() => useCameraVision());

    await act(async () => {
      const first = result.current.toggle();
      const second = result.current.toggle();
      await Promise.all([first, second]);
    });

    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(result.current.active).toBe(false);
  });

  it("si la cámara se corta sola (se desenchufa), el estado la sigue", async () => {
    const { fireEnded } = mockCamera();
    const { result } = renderHook(() => useCameraVision());
    await act(async () => {
      await result.current.toggle();
    });
    act(() => fireEnded());
    expect(result.current.active).toBe(false);
  });

  it("sin permiso o sin cámara no se rompe: queda apagada", async () => {
    vi.stubGlobal("navigator", {
      ...navigator,
      mediaDevices: { getUserMedia: vi.fn(async () => Promise.reject(new Error("NotAllowedError"))) },
    });
    const { result } = renderHook(() => useCameraVision());
    await act(async () => {
      await result.current.toggle();
    });
    expect(result.current.active).toBe(false);
  });

  it("con el celular conectado como cámara, abre ése y no la integrada", async () => {
    const { getUserMedia } = mockCamera();
    const cams = [
      { kind: "videoinput", deviceId: "int", label: "Integrated Camera" },
      { kind: "videoinput", deviceId: "phone", label: "DroidCam Source 3" },
    ];
    Object.assign(navigator.mediaDevices, { enumerateDevices: vi.fn(async () => cams) });
    const { result } = renderHook(() => useCameraVision());
    await act(async () => {
      await result.current.toggle();
    });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(getUserMedia).toHaveBeenCalledWith({ video: { deviceId: { exact: "phone" } }, audio: false });
  });

  it("la primera vez (sin nombres hasta dar permiso) abre la del sistema y, si había un celular, se pasa a ése", async () => {
    const { getUserMedia, stop } = mockCamera();
    const before = [{ kind: "videoinput", deviceId: "a", label: "" }, { kind: "videoinput", deviceId: "b", label: "" }];
    const after = [
      { kind: "videoinput", deviceId: "int", label: "Integrated Camera" },
      { kind: "videoinput", deviceId: "phone", label: "Iriun Webcam" },
    ];
    const enumerateDevices = vi.fn().mockResolvedValueOnce(before).mockResolvedValue(after);
    Object.assign(navigator.mediaDevices, { enumerateDevices });
    const { result } = renderHook(() => useCameraVision());
    await act(async () => {
      await result.current.toggle();
    });
    expect(getUserMedia).toHaveBeenNthCalledWith(1, { video: { facingMode: "user" }, audio: false });
    expect(getUserMedia).toHaveBeenNthCalledWith(2, { video: { deviceId: { exact: "phone" } }, audio: false });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(result.current.active).toBe(true);
  });
});
