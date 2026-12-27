/**
 * Cuándo el Observador mira por su cuenta, y cuándo se frena. Puro: recibe el
 * reloj y el estado, así se prueba sin esperar minutos.
 *
 * Dos disparadores (además del pedido a mano, que no pasa por acá): algo falló,
 * y la persona lleva un rato en la misma sección sin cambiar de lugar. Y dos
 * frenos: una espera mínima entre ideas, y callarse en una sección donde ya le
 * descartaron dos seguidas, hasta que la persona cambie de sección.
 */

export interface ObserverBrakes {
  /** Minutos mínimos entre dos ideas que salen solas. */
  cooldownMin: number;
  /** Minutos en la misma sección para considerar que la persona se trabó. */
  stuckMin: number;
}

export const DEFAULT_BRAKES: ObserverBrakes = { cooldownMin: 5, stuckMin: 4 };
/** Entre ideas se puede esperar hasta 4 horas. */
export const BRAKE_LIMITS = { cooldownMin: [1, 240], stuckMin: [1, 30] } as const;
/** Cuántas ideas descartadas seguidas hacen que se calle en esa sección. */
export const DISMISSALS_TO_MUTE = 2;

const STORAGE_KEY = "daimon.observer";

function clamp(value: unknown, [min, max]: readonly [number, number], fallback: number): number {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? Math.min(max, Math.max(min, Math.round(num))) : fallback;
}

export function clampBrakes(raw: unknown): ObserverBrakes {
  const partial = (typeof raw === "object" && raw !== null ? raw : {}) as Partial<ObserverBrakes>;
  return {
    cooldownMin: clamp(partial.cooldownMin, BRAKE_LIMITS.cooldownMin, DEFAULT_BRAKES.cooldownMin),
    stuckMin: clamp(partial.stuckMin, BRAKE_LIMITS.stuckMin, DEFAULT_BRAKES.stuckMin),
  };
}

export function loadBrakes(): ObserverBrakes {
  try {
    return clampBrakes(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}"));
  } catch {
    return { ...DEFAULT_BRAKES };
  }
}

export function saveBrakes(brakes: ObserverBrakes): ObserverBrakes {
  const clean = clampBrakes(brakes);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Sin almacenamiento los frenos valen para esta sesión.
  }
  return clean;
}

export interface PolicyState {
  section: string;
  /** Desde cuándo está en esta sección (o desde la última vez que se la dio por trabada). */
  sectionSince: number;
  /** La última vez que tocó algo: sin actividad reciente no está trabada, se fue. */
  lastActivityAt: number;
  /** Cuándo salió la última idea por su cuenta. */
  lastAutoAt: number | null;
  /** Ideas descartadas seguidas, sin abrir, en esta sección. */
  dismissed: number;
  /** La sección donde se calló. */
  mutedSection: string | null;
}

export function initialPolicy(section: string, now: number): PolicyState {
  return { section, sectionSince: now, lastActivityAt: now, lastAutoAt: null, dismissed: 0, mutedSection: null };
}

const MIN = 60_000;

/** Cambiar de sección reinicia la cuenta de "trabado" y levanta el silencio. */
export function onSection(state: PolicyState, section: string, now: number): PolicyState {
  if (section === state.section) return state;
  return { ...state, section, sectionSince: now, dismissed: 0, mutedSection: null };
}

export function onActivity(state: PolicyState, now: number): PolicyState {
  return { ...state, lastActivityAt: now };
}

/** Si puede salir una idea por su cuenta ahora: ni callado en esta sección, ni en la espera. */
export function canObserve(state: PolicyState, now: number, brakes: ObserverBrakes): boolean {
  if (state.mutedSection === state.section) return false;
  return state.lastAutoAt === null || now - state.lastAutoAt >= brakes.cooldownMin * MIN;
}

/** Trabada: lleva el tiempo configurado en la misma sección, y sigue ahí (tocó algo hace poco). */
export function isStuck(state: PolicyState, now: number, brakes: ObserverBrakes): boolean {
  const limit = brakes.stuckMin * MIN;
  return now - state.sectionSince >= limit && now - state.lastActivityAt < limit;
}

/** Se le pidió una idea por su cuenta: arranca la espera, y la cuenta de "trabado" vuelve a cero. */
export function onObserved(state: PolicyState, now: number): PolicyState {
  return { ...state, lastAutoAt: now, sectionSince: now };
}

/** La persona abrió la idea: le sirvió, o al menos la miró. */
export function onOpened(state: PolicyState): PolicyState {
  return { ...state, dismissed: 0 };
}

/** La descartó sin abrirla. A la segunda seguida, se calla en esta sección. */
export function onDismissed(state: PolicyState): PolicyState {
  const dismissed = state.dismissed + 1;
  return { ...state, dismissed, mutedSection: dismissed >= DISMISSALS_TO_MUTE ? state.section : state.mutedSection };
}
