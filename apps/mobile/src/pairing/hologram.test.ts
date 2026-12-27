import { describe, expect, it } from "vitest";

import {
  HOLO_MS,
  holoStep,
  lineasDeMarea,
  ordenDePixeles,
  type HoloPhase,
} from "./hologram";

describe("el holograma al escanear el código", () => {
  it("escanear forma el holograma, conectar abre la app y al terminar queda la app sola", () => {
    let fase: HoloPhase = "visor";
    fase = holoStep(fase, "leido");
    expect(fase).toBe("formando");
    fase = holoStep(fase, "conectado");
    expect(fase).toBe("abriendo");
    expect(holoStep(fase, "fin")).toBe("listo");
  });

  it("si la conexión falla el holograma se deshace y vuelve el visor", () => {
    expect(holoStep("formando", "fallo")).toBe("visor");
  });

  it("un evento fuera de lugar no salta fases (la cámara lee el mismo código muchas veces)", () => {
    expect(holoStep("visor", "conectado")).toBe("visor");
    expect(holoStep("formando", "leido")).toBe("formando");
    expect(holoStep("listo", "fallo")).toBe("listo");
  });

  it("la app se forma despacio pero en menos de tres segundos, y sin movimiento no dura nada", () => {
    expect(HOLO_MS.abrir).toBeGreaterThanOrEqual(1500);
    expect(HOLO_MS.formar + HOLO_MS.abrir).toBeLessThan(3000);
    expect(HOLO_MS.sinMovimiento).toBe(0);
  });
});

describe("la marea holográfica de afuera del visor", () => {
  it("cubre la pantalla entera con pocas líneas (liviana) y la segunda capa es otro dibujo", () => {
    const a = lineasDeMarea(412, 915);
    const b = lineasDeMarea(412, 915, 2.4);
    expect(a.length).toBeGreaterThan(60);
    expect(a.length).toBeLessThan(100);
    const ys = a.flatMap((d) =>
      [...d.matchAll(/[ML]-?[\d.]+ (-?[\d.]+)/g)].map((m) => Number(m[1])),
    );
    expect(ys.every(Number.isFinite)).toBe(true);
    expect(Math.min(...ys)).toBeLessThan(0);
    expect(Math.max(...ys)).toBeGreaterThan(915);
    expect(b).not.toEqual(a);
  });
});

describe("la app que se forma píxel a píxel", () => {
  it("cada píxel aparece una vez, del centro hacia afuera pero con desorden", () => {
    const orden = ordenDePixeles(11, 24);
    expect(orden).toHaveLength(11 * 24);
    expect(orden.every((d) => d >= 0 && d <= 1)).toBe(true);
    const en = (c: number, f: number) => orden[f * 11 + c]!;
    // El del centro aparece antes que las cuatro esquinas.
    for (const esquina of [en(0, 0), en(10, 0), en(0, 23), en(10, 23)])
      expect(en(5, 12)).toBeLessThan(esquina);
    // Hay desorden: dos vecinos a la misma distancia del centro no aparecen juntos.
    expect(new Set(orden.map((d) => d.toFixed(4))).size).toBeGreaterThan(
      orden.length * 0.8,
    );
  });

  it("es siempre el mismo dibujo (sin azar de verdad), así no cambia entre corridas", () => {
    expect(ordenDePixeles(11, 24)).toEqual(ordenDePixeles(11, 24));
  });
});
