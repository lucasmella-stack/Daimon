import { describe, expect, it } from "vitest";

import { pickCamera } from "./cameraDevice";

const cam = (deviceId: string, label: string) =>
  ({ kind: "videoinput", deviceId, label, groupId: "", toJSON: () => ({}) }) as MediaDeviceInfo;

describe("pickCamera: qué cámara usa Daimon para verte", () => {
  it("con el celular conectado como cámara (DroidCam), el celular", () => {
    expect(pickCamera([cam("int", "Integrated Camera: Integrated C"), cam("phone", "DroidCam Source 3")])).toBe("phone");
  });

  it("cualquier cámara externa le gana a la integrada de la notebook", () => {
    expect(pickCamera([cam("int", "Integrated Camera"), cam("usb", "Logitech BRIO")])).toBe("usb");
  });

  it("sólo la integrada: la del sistema (sin elegir)", () => {
    expect(pickCamera([cam("int", "Integrated Camera: Integrated C"), cam("int2", "Integrated Camera: Integrated I")])).toBeUndefined();
  });

  it("sin nombres (todavía sin permiso) no se adivina: la del sistema", () => {
    expect(pickCamera([cam("a", ""), cam("b", "")])).toBeUndefined();
  });

  it("los micrófonos no cuentan", () => {
    const mic = { ...cam("mic", "DroidCam Audio"), kind: "audioinput" } as MediaDeviceInfo;
    expect(pickCamera([cam("int", "Integrated Camera"), mic])).toBeUndefined();
  });
});
