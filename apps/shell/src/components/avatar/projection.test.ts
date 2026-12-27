import { describe, expect, it } from "vitest";

import { approach, gazeForPointer, headYaw, lerpQuad, projectPoint, quadMatrix3d, sampleYaw, yawForPointer, type Quad } from "./projection";

const YAWS = [-6, -3, 0, 3, 6];

describe("sampleYaw", () => {
  it("elige los dos cuadros vecinos y la mezcla", () => {
    expect(sampleYaw(YAWS, 1.5)).toEqual({ lower: 2, upper: 3, t: 0.5 });
  });

  it("un ángulo exacto muestra un solo cuadro", () => {
    const s = sampleYaw(YAWS, 3);
    expect(s.lower).toBe(3);
    expect(s.t).toBe(0);
  });

  it("fuera del rango se queda en el extremo", () => {
    expect(sampleYaw(YAWS, -40)).toEqual({ lower: 0, upper: 0, t: 0 });
    expect(sampleYaw(YAWS, 40)).toEqual({ lower: 4, upper: 4, t: 0 });
  });
});

describe("quadMatrix3d", () => {
  const trapezoid: Quad = [
    [10, 12],
    [90, 4],
    [94, 70],
    [8, 60],
  ];

  it("lleva cada esquina del rectángulo a su esquina del cuadrilátero", () => {
    const corners: [number, number][] = [
      [0, 0],
      [100, 0],
      [100, 73],
      [0, 73],
    ];
    corners.forEach(([x, y], i) => {
      const [px, py] = projectPoint(100, 73, trapezoid, x, y);
      const [qx, qy] = trapezoid[i as 0 | 1 | 2 | 3];
      expect(px).toBeCloseTo(qx, 3);
      expect(py).toBeCloseTo(qy, 3);
    });
  });

  it("un rectángulo alineado es una escala más una traslación", () => {
    const m = quadMatrix3d(100, 50, [
      [20, 10],
      [220, 10],
      [220, 110],
      [20, 110],
    ]);
    expect(m).toBe("matrix3d(2,0,0,0,0,2,0,0,0,0,1,0,20,10,0,1)");
  });
});

describe("lerpQuad", () => {
  it("mezcla las esquinas", () => {
    const a: Quad = [[0, 0], [10, 0], [10, 10], [0, 10]];
    const b: Quad = [[2, 2], [12, 2], [12, 12], [2, 12]];
    expect(lerpQuad(a, b, 0.5)[2]).toEqual([11, 11]);
  });
});

describe("cursor", () => {
  it("la cabeza nunca pasa el tope y mira para el lado del cursor", () => {
    expect(yawForPointer(5000, 36)).toBeLessThanOrEqual(36);
    expect(yawForPointer(-5000, 36)).toBeGreaterThanOrEqual(-36);
    expect(yawForPointer(200, 36)).toBeGreaterThan(0);
  });

  it("approach converge y no se pasa", () => {
    let v = 0;
    for (let i = 0; i < 120; i++) v = approach(v, 10, 16);
    expect(v).toBeGreaterThan(9.99);
    expect(v).toBeLessThanOrEqual(10);
  });
});

describe("headYaw", () => {
  it("suma el cursor y la expresión sin pasar el tope", () => {
    expect(headYaw(10, 12, 36)).toBe(22);
    expect(headYaw(30, 16, 36)).toBe(36);
    expect(headYaw(-30, -16, 36)).toBe(-36);
  });
});

describe("gazeForPointer", () => {
  it("el recorrido alcanza para que se note: casi un ojo y medio de costado", () => {
    const far = gazeForPointer(2000, 2000);
    expect(far.x).toBeGreaterThanOrEqual(16);
    expect(far.y).toBeGreaterThanOrEqual(11);
    expect(gazeForPointer(0, 0)).toEqual({ x: 0, y: 0 });
  });
});
