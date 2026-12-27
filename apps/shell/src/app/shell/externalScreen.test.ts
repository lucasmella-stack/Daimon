import { describe, expect, it } from "vitest";

import {
  isExternalScreenActive,
  MAX_FRAME_CHARS,
  parsePointedFrame,
  parsePointedPointer,
  screenBubbleAmplitude,
} from "./externalScreen";

describe("parsePointedFrame: lo señalado que llega de la pantallita", () => {
  it("devuelve la imagen de lo señalado", () => {
    expect(parsePointedFrame("point|CCCC")).toBe("CCCC");
  });

  it("conserva las barras y los + del base64 (corta sólo en el primer separador)", () => {
    expect(parsePointedFrame("point|ab/c+d/ef==")).toBe("ab/c+d/ef==");
    // Un `|` no es base64: después del separador, ya no es una imagen.
    expect(parsePointedFrame("point|a|b")).toBeNull();
  });

  // Lo señalado viaja con el punto (el centro de los trazos, en el escritorio): ahí mira y
  // hace clic Daimon cuando se le pide que arregle algo.
  it("lo señalado puede traer el punto señalado después de la imagen", () => {
    expect(parsePointedFrame("point|CCCC|2020,100")).toBe("CCCC");
    expect(parsePointedPointer("point|CCCC|2020,100")).toEqual([2020, 100]);
    expect(parsePointedPointer("point|CCCC")).toBeNull();
    expect(parsePointedPointer("point|CCCC|no,es")).toBeNull();
  });

  it("descarta payloads sin separador o sin imagen", () => {
    expect(parsePointedFrame("")).toBeNull();
    expect(parsePointedFrame("point")).toBeNull();
    expect(parsePointedFrame("point|")).toBeNull();
  });

  // Antes un canal desconocido se tomaba por una captura suelta, que abría un turno de chat
  // con la imagen. Los canales `shot` y `live` ya no existen: nada que no sea lo señalado entra.
  it("un canal que no es el de lo señalado no entra", () => {
    expect(parsePointedFrame("shot|AAAA")).toBeNull();
    expect(parsePointedFrame("live|AAAA")).toBeNull();
    expect(parsePointedFrame("otro|AAAA")).toBeNull();
  });

  it("rechaza lo que no es base64 o es desmedido", () => {
    expect(parsePointedFrame("point|<script>")).toBeNull();
    expect(parsePointedFrame(`point|${"A".repeat(MAX_FRAME_CHARS + 4)}`)).toBeNull();
  });
});

describe("isExternalScreenActive", () => {
  it("se enciende mientras se comparte pantalla", () => {
    expect(
      isExternalScreenActive({
        screenShareMode: true,
        proactiveEnabled: false,
        hasActiveNotification: false,
      }),
    ).toBe(true);
  });

  it("y con un aviso proactivo esperando, sólo si lo proactivo está habilitado", () => {
    expect(
      isExternalScreenActive({
        screenShareMode: false,
        proactiveEnabled: true,
        hasActiveNotification: true,
      }),
    ).toBe(true);
    expect(
      isExternalScreenActive({
        screenShareMode: false,
        proactiveEnabled: false,
        hasActiveNotification: true,
      }),
    ).toBe(false);
  });

  it("no es un lanzador permanente: sin nada de eso, apagada", () => {
    expect(
      isExternalScreenActive({
        screenShareMode: false,
        proactiveEnabled: true,
        hasActiveNotification: false,
      }),
    ).toBe(false);
  });
});

describe("screenBubbleAmplitude", () => {
  it("redondea a un decimal", () => {
    expect(screenBubbleAmplitude(0.4444)).toBe(0.4);
    expect(screenBubbleAmplitude(0.55)).toBe(0.6);
    expect(screenBubbleAmplitude(0)).toBe(0);
    expect(screenBubbleAmplitude(1)).toBe(1);
  });
});

describe("isExternalScreenActive: los avisos afuera sólo con la app atrás (16/12)", () => {
  const base = { screenShareMode: false, proactiveEnabled: true, hasActiveNotification: true };
  it("con la app al frente el aviso va a la campanita, no a la pantallita", () => {
    expect(isExternalScreenActive({ ...base, appAlFrente: true })).toBe(false);
  });
  it("con la app atrás o minimizada, el aviso sale en la pantallita", () => {
    expect(isExternalScreenActive({ ...base, appAlFrente: false })).toBe(true);
  });
  it("compartiendo pantalla sigue aunque la app esté al frente", () => {
    expect(isExternalScreenActive({ ...base, screenShareMode: true, appAlFrente: true })).toBe(true);
  });
  it("un aviso de la PC sale aunque el modo proactivo esté apagado", () => {
    expect(isExternalScreenActive({ ...base, proactiveEnabled: false, appAlFrente: false, hayAvisoPc: true })).toBe(true);
    expect(isExternalScreenActive({ ...base, proactiveEnabled: false, appAlFrente: false, hayAvisoPc: false })).toBe(false);
  });
});
