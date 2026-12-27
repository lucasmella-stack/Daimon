import {
  COMPANION_ACT_LEVEL_OPTIONS,
  COMPANION_REPLY_OPTIONS,
  normalizeProfile,
  SHARED_DEFAULTS,
  isPaletteTheme,
  type SharedSettings,
} from "@daimon/core";

/** Lo que vino del host, con cada valor validado: lo que no sirve vuelve al de fábrica. */
export function normalizeShared(raw: Record<string, unknown>, ids: { eyes: readonly string[]; shells: readonly string[] }): SharedSettings {
  const pick = <K extends keyof SharedSettings>(key: K, ok: (value: unknown) => boolean): SharedSettings[K] =>
    (ok(raw[key]) ? raw[key] : SHARED_DEFAULTS[key]) as SharedSettings[K];
  const text = (value: unknown) => typeof value === "string" && value.trim().length > 0;
  const bool = (value: unknown) => typeof value === "boolean";
  const num = (value: unknown) => typeof value === "number" && Number.isFinite(value);
  const hour = (value: unknown) => num(value) && Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 23;
  return {
    daimonName: pick("daimonName", text),
    daimonPersonality: pick("daimonPersonality", text),
    identityOnboarded: pick("identityOnboarded", bool),
    eyeStyle: pick("eyeStyle", (value) => ids.eyes.includes(value as string)),
    shellColor: pick("shellColor", (value) => ids.shells.includes(value as string)),
    uiHue: pick("uiHue", (value) => value === null || num(value)),
    editorTheme: pick("editorTheme", (value) => value === "auto" || isPaletteTheme(value)),
    profile: normalizeProfile(raw.profile),
    cloudVoiceSpeaksPrivate: raw.cloudVoiceSpeaksPrivate === true,
    companionReply: pick("companionReply", (value) => COMPANION_REPLY_OPTIONS.some((option) => option.value === value)),
    // Las manos sólo se prenden con un sí explícito.
    companionHands: raw.companionHands === true,
    companionActLevel: pick("companionActLevel", (value) => COMPANION_ACT_LEVEL_OPTIONS.some((option) => option.value === value)),
    proactiveEnabled: pick("proactiveEnabled", bool),
    proactiveInterval: pick("proactiveInterval", (value) => num(value) && (value as number) >= 300),
    proactiveNotificationTtl: pick("proactiveNotificationTtl", (value) => num(value) && (value as number) >= 10),
    proposalTypes: { ...SHARED_DEFAULTS.proposalTypes, ...((raw.proposalTypes as SharedSettings["proposalTypes"]) ?? {}) },
    nightStartHour: pick("nightStartHour", hour),
    nightEndHour: pick("nightEndHour", hour),
  };
}
