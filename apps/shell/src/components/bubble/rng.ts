export type Sparkle = { id: number; x: number; y: number; r: number; duration: number; delay: number };
export type Comet = { id: number; x1: number; y1: number; x2: number; y2: number; duration: number; delay: number };

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function buildSparkles(count: number): Sparkle[] {
  const rand = mulberry32(0xda1ec0de);
  const cx = 256;
  const cy = 256;
  const maxR = 200;
  const out: Sparkle[] = [];
  for (let i = 0; i < count; i += 1) {
    const angle = rand() * Math.PI * 2;
    const dist = Math.sqrt(rand()) * maxR;
    out.push({
      id: i,
      x: cx + Math.cos(angle) * dist,
      y: cy + Math.sin(angle) * dist,
      r: 0.8 + rand() * 1.8,
      duration: 1.6 + rand() * 2.4,
      delay: rand() * 3,
    });
  }
  return out;
}

export function buildComets(count: number): Comet[] {
  const rand = mulberry32(0xc0ffee42);
  const cx = 256;
  const cy = 256;
  const innerR = 200;
  const out: Comet[] = [];
  for (let i = 0; i < count; i += 1) {
    const a1 = rand() * Math.PI * 2;
    const a2 = a1 + Math.PI * (0.55 + rand() * 0.5);
    const r1 = innerR * (0.55 + rand() * 0.35);
    const r2 = innerR * (0.55 + rand() * 0.35);
    out.push({
      id: i,
      x1: cx + Math.cos(a1) * r1,
      y1: cy + Math.sin(a1) * r1,
      x2: cx + Math.cos(a2) * r2,
      y2: cy + Math.sin(a2) * r2,
      duration: 1.8 + rand() * 1.6,
      delay: rand() * 3.5,
    });
  }
  return out;
}

/** HSL hue rotation matrix for feColorMatrix. Preserves alpha and luminance. */
export function hueRotateMatrix(deg: number): string {
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const lumR = 0.213;
  const lumG = 0.715;
  const lumB = 0.072;
  const m = [
    lumR + cos * (1 - lumR) + sin * -lumR,
    lumG + cos * -lumG + sin * -lumG,
    lumB + cos * -lumB + sin * (1 - lumB),
    0,
    0,
    lumR + cos * -lumR + sin * 0.143,
    lumG + cos * (1 - lumG) + sin * 0.14,
    lumB + cos * -lumB + sin * -0.283,
    0,
    0,
    lumR + cos * -lumR + sin * -(1 - lumR),
    lumG + cos * -lumG + sin * lumG,
    lumB + cos * (1 - lumB) + sin * lumB,
    0,
    0,
    0,
    0,
    0,
    1,
    0,
  ];
  return m.map((v) => v.toFixed(4)).join(" ");
}
