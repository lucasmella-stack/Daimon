/**
 * Lo de Ajustes que comparten el escritorio y el teléfono para mostrarlo igual (spec
 * 2026-11-26-ajustes-compartidos): la ficha de la persona con sus candados y su semana, cómo contesta
 * Daimon cuando acompaña, las personalidades listas y los topes de la proactividad. Puro: el
 * escritorio lo reexporta desde sus módulos de siempre (`app/profile.ts`, `app/companion.ts`…).
 */

import { DEFAULT_IDENTITY } from "./identity";

/** Los casilleros, en el orden de la ficha. `lead` es cómo se lo cuenta Daimon a sí mismo. */
export const PROFILE_FIELDS = [
  { id: 'work', label: 'A qué te dedicás', lead: 'Se dedica a' },
  { id: 'help', label: 'En qué querés que te ayude', lead: 'Quiere ayuda con' },
  { id: 'explain', label: 'Cómo querés que te explique', lead: 'Prefiere que le explique así' },
  { id: 'grow', label: 'En qué querés crecer', lead: 'Quiere crecer en' },
] as const;

export type ProfileFieldId = (typeof PROFILE_FIELDS)[number]['id'];

export interface ProfileEntry {
  text: string;
  /** Con candado no sale de esta máquina. */
  locked: boolean;
}

/** Los días, en el orden en que se muestran. Cada uno puede tener su propio horario. */
export const WEEK_DAYS = [
  { id: 'mon', label: 'Lunes' },
  { id: 'tue', label: 'Martes' },
  { id: 'wed', label: 'Miércoles' },
  { id: 'thu', label: 'Jueves' },
  { id: 'fri', label: 'Viernes' },
  { id: 'sat', label: 'Sábado' },
  { id: 'sun', label: 'Domingo' },
] as const;

export type WeekDayId = (typeof WEEK_DAYS)[number]['id'];

/** Horas enteras, de 0 a 23; `null` = sin marcar. */
export interface DayHours {
  workFrom: number | null;
  workTo: number | null;
  quietFrom: number | null;
  quietTo: number | null;
}

export interface PersonProfile {
  entries: Record<ProfileFieldId, ProfileEntry>;
  week: Record<WeekDayId, DayHours>;
}

export const MAX_PROFILE_ENTRY_CHARS = 400;


/** Un día sin nada marcado. */
export function emptyDay(): DayHours {
  return { workFrom: null, workTo: null, quietFrom: null, quietTo: null };
}

/** Una ficha vacía y sin candados. Siempre un objeto nuevo: se edita en el lugar. */
export function emptyProfile(): PersonProfile {
  return {
    entries: {
      work: { text: '', locked: false },
      help: { text: '', locked: false },
      explain: { text: '', locked: false },
      grow: { text: '', locked: false },
    },
    week: {
      mon: emptyDay(),
      tue: emptyDay(),
      wed: emptyDay(),
      thu: emptyDay(),
      fri: emptyDay(),
      sat: emptyDay(),
      sun: emptyDay(),
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function hour(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 23 ? value : null;
}

/** Lo guardado puede venir de una versión vieja o editado a mano: se queda lo válido. */
export function normalizeProfile(raw: unknown): PersonProfile {
  const profile = emptyProfile();
  const source = asRecord(raw);
  if (!source) return profile;

  const entries = asRecord(source.entries);
  if (entries) {
    for (const { id } of PROFILE_FIELDS) {
      const entry = asRecord(entries[id]);
      if (!entry) continue;
      profile.entries[id] = {
        text: typeof entry.text === 'string' ? Array.from(entry.text).slice(0, MAX_PROFILE_ENTRY_CHARS).join('') : '',
        // Falla cerrado: sólo `false` (o nada guardado) es "sin candado".
        locked: entry.locked !== false && entry.locked !== undefined,
      };
    }
  }

  const week = asRecord(source.week);
  if (week) {
    for (const { id } of WEEK_DAYS) {
      const day = asRecord(week[id]);
      if (!day) continue;
      profile.week[id] = {
        workFrom: hour(day.workFrom),
        workTo: hour(day.workTo),
        quietFrom: hour(day.quietFrom),
        quietTo: hour(day.quietTo),
      };
    }
  }
  return profile;
}

/** `Date.getDay()` (0 = domingo) a los días de la ficha. */
const DAY_BY_INDEX: WeekDayId[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/**
 * ¿Es hora de no molestar? (etapa 5 del recorrido de Ajustes: "respeta tu semana").
 * Cada día tiene su horario; uno que cruza la medianoche (de 22 a 7) sigue en la
 * madrugada del día siguiente. El final no entra: de 13 a 15, a las 15 ya se puede.
 * Un horario a medio marcar, o con el mismo desde y hasta, no cuenta.
 */
export function isQuietTime(week: Record<WeekDayId, DayHours>, now: Date): boolean {
  const hour = now.getHours();
  const today = week[DAY_BY_INDEX[now.getDay()] as WeekDayId];
  const yesterday = week[DAY_BY_INDEX[(now.getDay() + 6) % 7] as WeekDayId];
  const window = (day: DayHours | undefined) =>
    day && day.quietFrom !== null && day.quietTo !== null && day.quietFrom !== day.quietTo
      ? { from: day.quietFrom, to: day.quietTo }
      : null;
  const own = window(today);
  if (own) {
    if (own.from < own.to && hour >= own.from && hour < own.to) return true;
    if (own.from > own.to && hour >= own.from) return true;
  }
  // La cola de un horario de ayer que cruzó la medianoche.
  const tail = window(yesterday);
  return Boolean(tail && tail.from > tail.to && hour < tail.to);
}


/** Cómo contesta Daimon cuando te acompaña: hablando, o escribiendo en su globo. */
export type CompanionReply = "voice" | "text";

export const DEFAULT_COMPANION_REPLY: CompanionReply = "voice";

export function isCompanionReply(value: unknown): value is CompanionReply {
  return value === "voice" || value === "text";
}

/** Las dos maneras de contestar, como se le ofrecen a la persona: al sacarlo y en Ajustes. */
export const COMPANION_REPLY_OPTIONS: readonly { value: CompanionReply; label: string }[] = [
  { value: "voice", label: "Por voz" },
  { value: "text", label: "Por escrito" },
];

/**
 * Cuánto pregunta antes de actuar cuando arregla lo que le señalás (spec del acompañante,
 * D3). Los mismos tres niveles que el host (`computer_policy.py`).
 */
export type CompanionActLevel = "confirm_each" | "plan_then_act" | "act_silently";

export const DEFAULT_COMPANION_ACT_LEVEL: CompanionActLevel = "plan_then_act";

export function isCompanionActLevel(value: unknown): value is CompanionActLevel {
  return value === "confirm_each" || value === "plan_then_act" || value === "act_silently";
}

export const COMPANION_ACT_LEVEL_OPTIONS: readonly { value: CompanionActLevel; label: string; description: string }[] = [
  { value: "confirm_each", label: "Confirma cada paso", description: "Antes de cada clic o tecla te pregunta Sí o No." },
  {
    value: "plan_then_act",
    label: "Cuenta el plan y actúa",
    description: "Te dice qué va a hacer y lo hace. Lo sensible (pagar, borrar, enviar) te lo pregunta.",
  },
  {
    value: "act_silently",
    label: "Actúa sin contar",
    description: "Lo hace sin preguntar, tampoco lo sensible. Las contraseñas no las escribe nunca.",
  },
];


const PROFILE_HEADER = "Lo que sé de la persona con la que trabajo:";

/**
 * Lo que le llega al modelo de la ficha: los casilleros con texto que están en ese estado de candado,
 * uno por línea. Sin ninguno, nada: ni el encabezado. Tu semana no entra. Lo abierto va en el system;
 * lo que tiene candado viaja aparte (`private_context`) y lo agrega el host sólo en un turno local.
 * La misma en el escritorio y en el teléfono.
 */
export function profilePrompt(profile: PersonProfile, locked: boolean): string {
  const lines = PROFILE_FIELDS.flatMap(({ id, lead }) => {
    const entry = profile.entries[id];
    const text = entry.text.replace(/\s+/g, " ").trim();
    return text && entry.locked === locked ? [`- ${lead}: ${text}`] : [];
  });
  return lines.length > 0 ? [PROFILE_HEADER, ...lines].join("\n") : "";
}

export interface PersonalityPreset {
  id: string;
  label: string;
  personality: string;
}

/** Ready-made personalities the user can pick (or write their own). */
export const PERSONALITY_PRESETS: readonly PersonalityPreset[] = [
  { id: 'companero', label: 'Compañero', personality: DEFAULT_IDENTITY.personality },
  {
    id: 'profesional',
    label: 'Profesional',
    personality: 'Sobrio, preciso y formal; va al grano, sin chistes ni adornos.',
  },
  {
    id: 'mentor',
    label: 'Mentor',
    personality: 'Paciente y didáctico; explica el porqué y alienta sin condescender.',
  },
  {
    id: 'corsario',
    label: 'Corsario',
    personality: 'Juguetón, con humor de corsario espacial, pero siempre claro y útil.',
  },
];


// ---------------------------------------------------------------------------------------------
// Proactividad: los topes y pasos de sus contadores (`ProactiveSection` del escritorio).

export const PROACTIVE_MIN_INTERVAL_MINUTES = 5;
// Hasta 4 horas.
export const PROACTIVE_MAX_INTERVAL_MINUTES = 240;
export const PROACTIVE_MIN_TTL_SECONDS = 10;
export const PROACTIVE_MAX_TTL_SECONDS = 180;
export const PROACTIVE_TTL_STEP_SECONDS = 5;

/**
 * Los pasos de un contador de minutos que llega hasta horas: de a 1 hasta los 10, de a 5 hasta la
 * hora y de a 30 después. Con un paso fijo de un minuto, llegar a 4 horas eran 240 toques.
 */
function stepAt(minutes: number, direction: 1 | -1): number {
  // Al bajar, el paso lo decide el tramo de abajo: de 60 se baja a 55, no a 30.
  const edge = direction === 1 ? minutes : minutes - 1;
  if (edge < 10) return 1;
  if (edge < 60) return 5;
  return 30;
}

export function stepMinutes(minutes: number, direction: 1 | -1, min: number, max: number): number {
  const step = stepAt(minutes, direction);
  // Cae siempre en un múltiplo del paso, aunque el valor guardado no lo fuera (13 → 15, no 18).
  const next = direction === 1 ? Math.floor(minutes / step) * step + step : Math.ceil(minutes / step) * step - step;
  return Math.min(max, Math.max(min, next));
}

/**
 * Lo que se escribió en el número de un contador:
 * el primer número que aparezca, redondeado; acepta coma o punto. `null` si no hay ninguno. Quien
 * lo usa lo lleva a su rango.
 */
export function parseTypedNumber(text: string): number | null {
  const match = /-?\d+(?:[.,]\d+)?/.exec(text);
  if (!match) return null;
  const value = Math.round(Number(match[0].replace(",", ".")));
  return Number.isFinite(value) ? value : null;
}

/** «45 min», «1 h», «1 h 30». */
export function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest === 0 ? `${minutes / 60} h` : `${Math.floor(minutes / 60)} h ${rest}`;
}

/**
 * Los Ajustes compartidos de fábrica: lo que vale cuando el host todavía no tiene nada. Los mismos que
 * `DEFAULT_SETTINGS` del escritorio (un test lo controla).
 */
export const SHARED_DEFAULTS = {
  daimonName: DEFAULT_IDENTITY.name,
  daimonPersonality: DEFAULT_IDENTITY.personality,
  identityOnboarded: false,
  eyeStyle: "daimon" as string,
  shellColor: "crema" as string,
  uiHue: null as number | null,
  /** El tema (`THEME_OPTIONS` del shell, `PALETTE_THEME_IDS`) o `auto`, que sigue la franja nocturna. */
  editorTheme: "auto" as string,
  profile: emptyProfile(),
  cloudVoiceSpeaksPrivate: false,
  companionReply: DEFAULT_COMPANION_REPLY as CompanionReply,
  companionHands: false,
  companionActLevel: DEFAULT_COMPANION_ACT_LEVEL as CompanionActLevel,
  proactiveEnabled: false,
  proactiveInterval: 600,
  proactiveNotificationTtl: 45,
  proposalTypes: {
    cleanup: { enabled: true, canExecute: false },
    repos: { enabled: true, canExecute: false },
    system: { enabled: true, canExecute: false },
    drivers: { enabled: false, canExecute: false },
    // Los avisos del traje (15/12): Daimon se arregla solo, con tu sí.
    pc: { enabled: true, canExecute: true },
  } as Record<string, { enabled: boolean; canExecute: boolean }>,
  nightStartHour: 20,
  nightEndHour: 7,
};

export type SharedSettings = typeof SHARED_DEFAULTS;
