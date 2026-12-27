import {
  DEFAULT_COMPANION_ACT_LEVEL,
  DEFAULT_COMPANION_REPLY,
  isCompanionActLevel,
  isCompanionReply,
} from '../app/companion';
import { useEffect, useState } from 'react';

import { DEFAULT_IDENTITY, EYE_STYLE_CHANGED_EVENT, SETTINGS_STORAGE_KEY } from '../app/identity';
import { DEFAULT_PROFILE_ID } from '../voice/types';
import {
  ARCHIVED_LOCAL_MODEL_IDS,
  DEFAULT_LOCAL_MODEL_ID,
  DEFAULT_CLOUD_MODEL_ID,
  MODEL_CATALOG,
  modelProviderById,
} from '../app/models';
import { DEFAULT_UI_FONT, isEditorThemeSetting, isUiFont } from '../app/themes';
import type { DaimonSettings } from '../app/settingsTypes';
import { DEFAULT_EYE_STYLE, isEyeStyleId } from '../components/avatar/eyes';
import { DEFAULT_SHELL_COLOR, isShellColorId } from '../components/avatar/shells';
import { DEFAULT_FONT_SCALE, normalizeFontScale } from '../app/fontScale';
import { emptyProfile, normalizeProfile } from '../app/profile';
import { useSharedSettingsSync } from './useSharedSettingsSync';

export const DEFAULT_SETTINGS: DaimonSettings = {
  daimonName: DEFAULT_IDENTITY.name,
  daimonPersonality: DEFAULT_IDENTITY.personality,
  identityOnboarded: false,
  proactiveEnabled: false,
  proactiveInterval: 600,
  proactiveNotificationTtl: 45,
  proposalTypes: {
    cleanup: { enabled: true, canExecute: false },
    repos: { enabled: true, canExecute: false },
    system: { enabled: true, canExecute: false },
    drivers: { enabled: false, canExecute: false },
    // El clic en «Sí, hacelo» ya es la confirmación: reiniciar o recalibrar un motor no borra nada.
    pc: { enabled: true, canExecute: true },
  },
  bubbleDockedCorner: 'bottom-right',
  editorTheme: 'auto',
  uiFont: DEFAULT_UI_FONT,
  fontScale: DEFAULT_FONT_SCALE,
  nightStartHour: 20,
  nightEndHour: 7,
  eyeStyle: DEFAULT_EYE_STYLE,
  shellColor: DEFAULT_SHELL_COLOR,
  // Blanco y negro de fábrica: el color de la interfaz se elige, no se impone.
  uiHue: null,
  radarSweepSound: 'Detector',
  apiKeys: {},
  modelMode: 'local',
  localModel: DEFAULT_LOCAL_MODEL_ID,
  cloudModel: DEFAULT_CLOUD_MODEL_ID,
  voiceProfileId: DEFAULT_PROFILE_ID,
  helpCorner: 'bottom-right',
  companionReply: DEFAULT_COMPANION_REPLY,
  companionHands: false,
  companionActLevel: DEFAULT_COMPANION_ACT_LEVEL,
  profile: emptyProfile(),
  voiceBargeIn: false,
  cloudVoiceSpeaksPrivate: false,
};

const ARCHIVED = new Set<string>(ARCHIVED_LOCAL_MODEL_IDS);

function migratedLocalModel(id: string | undefined): string | undefined {
  if (!id) return undefined;
  if (ARCHIVED.has(id)) return DEFAULT_LOCAL_MODEL_ID;
  return modelProviderById(MODEL_CATALOG, id) === 'local' ? id : undefined;
}

function migratedCloudModel(id: string | undefined): string | undefined {
  if (!id || id === 'hybrid-auto') return undefined;
  return modelProviderById(MODEL_CATALOG, id) === 'cloud' ? id : undefined;
}

/** Los ajustes guardados, ya migrados. La pantallita (otra ventana) los lee igual que la app. */
export function readInitialSettings(): DaimonSettings {
  const saved = localStorage.getItem(SETTINGS_STORAGE_KEY);
  if (!saved) return DEFAULT_SETTINGS;
  try {
    return normalizeSettings(JSON.parse(saved) as Partial<DaimonSettings>);
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/**
 * Unos Ajustes guardados (los de esta ventana, o los mezclados con los del host), ya migrados y con
 * cada valor validado: lo que no sirve vuelve al de fábrica.
 */
export function normalizeSettings(raw: Partial<DaimonSettings>): DaimonSettings {
  try {
    // El modo Sensei se retiró (27/9/2026): un `senseiMode` guardado se lee y
    // se descarta, para que no vuelva a escribirse con cada cambio de ajustes.
    // El color de ojos a mano (`screenHue`, y antes `orbHue`) se retiró el 28/9/2026:
    // cada personaje trae el suyo. Mismo trato: se descarta.
    // Los atajos de adentro de la app (F2, Alt+A, Alt+H) se retiraron el 15/10/2026: los de
    // verdad son los del sistema (Alt+Z/X/C). Lo guardado se descarta igual.
    const {
      senseiMode: _retired,
      screenHue: _retiredHue,
      orbHue: _retiredOrbHue,
      shortcutToggleVoice: _retiredF2,
      shortcutAcceptPending: _retiredAltA,
      shortcutCallAssistance: _retiredAltH,
      ...current
    } = raw as Partial<DaimonSettings> & {
      senseiMode?: boolean;
      screenHue?: number;
      orbHue?: number;
      shortcutToggleVoice?: string;
      shortcutAcceptPending?: string;
      shortcutCallAssistance?: string;
    };
    const parsed = { ...DEFAULT_SETTINGS, ...current } as DaimonSettings;
    // Migración: el default viejo (60s) hacía que el agente hable en loop —
    // en una GPU local cada generación tarda ~1 min y al terminar ya vuelve a
    // estar "idle". Piso razonable: 5 minutos.
    if (parsed.proactiveInterval < 300) parsed.proactiveInterval = 600;
    if (!parsed.proactiveNotificationTtl || parsed.proactiveNotificationTtl < 10) {
      parsed.proactiveNotificationTtl = 45;
    }
    // Migración: usuarios existentes (ya tienen settings) no deben ver el
    // onboarding de identidad; solo los nuevos (sin blob guardado) lo ven.
    if (raw.identityOnboarded === undefined) parsed.identityOnboarded = true;
    // Migración: antes había un solo chatModel; ahora hay uno local y uno
    // cloud por separado.
    parsed.localModel =
      parsed.localModel ?? migratedLocalModel(raw.chatModel) ?? DEFAULT_LOCAL_MODEL_ID;
    // Migración: los ids de la etapa anterior (daimon-x/r, 1.5B, 3B) se fueron
    // del catálogo; quien los tenga guardados pasa al único modelo local.
    if (ARCHIVED.has(parsed.localModel) || modelProviderById(MODEL_CATALOG, parsed.localModel) !== 'local') {
      parsed.localModel = DEFAULT_LOCAL_MODEL_ID;
    }
    parsed.cloudModel = parsed.cloudModel ?? migratedCloudModel(raw.chatModel) ?? DEFAULT_CLOUD_MODEL_ID;
    // El modo híbrido se retiró (26/9/2026): quien lo tenía guardado vuelve a local.
    if (raw.chatModel === 'hybrid-auto' || (parsed.modelMode as string) === 'hybrid') {
      parsed.modelMode = 'local';
    }
    // Sin voz elegida (o con la vieja 'daimon-voice'), la de siempre: Marvin en Piper.
    if (raw.voiceProfileId === undefined || raw.voiceProfileId === 'daimon-voice') {
      parsed.voiceProfileId = DEFAULT_PROFILE_ID;
    }
    // Marvin con XTTS en CPU tarda ~3,6 veces lo que dura el audio y la voz salía
    // cortada; Lucas eligió su misma voz de Marvin en Piper (29/9/2026). Una sola
    // vez: quien vuelva a elegir XTTS a propósito se queda con XTTS.
    if (!raw.voicePiperMigrated) {
      if (parsed.voiceProfileId === 'marvin') parsed.voiceProfileId = 'marvin-piper';
      parsed.voicePiperMigrated = true;
    }
    // Tema y fuente viajan tal cual a `data-theme`/`data-font`: un id que el
    // CSS no conoce dejaría la UI sin paleta. `monokai` (el Monokai viejo) es
    // hoy el filtro por defecto de Monokai Pro, así que sigue valiendo.
    if (!isEditorThemeSetting(parsed.editorTheme)) parsed.editorTheme = DEFAULT_SETTINGS.editorTheme;
    if (!isUiFont(parsed.uiFont)) parsed.uiFont = DEFAULT_UI_FONT;
    // JetBrains era la de fábrica, así que casi nadie la eligió: pasa una sola vez a la
    // de Daimon (14/12). Quien vuelva a elegir JetBrains a propósito se queda con ella.
    if (!raw.uiFontDaimonMigrated) {
      if (parsed.uiFont === 'jetbrains') parsed.uiFont = 'daimon';
      parsed.uiFontDaimonMigrated = true;
    }
    parsed.fontScale = normalizeFontScale(parsed.fontScale);
    if (!isEyeStyleId(parsed.eyeStyle)) parsed.eyeStyle = DEFAULT_EYE_STYLE;
    if (!isShellColorId(parsed.shellColor)) parsed.shellColor = DEFAULT_SHELL_COLOR;
    if (parsed.helpCorner !== 'bottom-right' && parsed.helpCorner !== 'bottom-left') parsed.helpCorner = 'bottom-right';
    if (!isCompanionReply(parsed.companionReply)) parsed.companionReply = DEFAULT_COMPANION_REPLY;
    // Las manos sólo se prenden con un sí explícito: cualquier otra cosa guardada es apagado.
    parsed.companionHands = parsed.companionHands === true;
    if (!isCompanionActLevel(parsed.companionActLevel)) parsed.companionActLevel = DEFAULT_COMPANION_ACT_LEVEL;
    parsed.profile = normalizeProfile(raw.profile);
    // Deep-merge proposal types so older blobs gain any new/missing kinds.
    parsed.proposalTypes = {
      ...DEFAULT_SETTINGS.proposalTypes,
      ...(raw.proposalTypes ?? {}),
    };
    return parsed;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function useDaimonSettings() {
  const [settings, setSettings] = useState<DaimonSettings>(readInitialSettings);
  // Lo compartido con el teléfono se lee y se guarda en el host.
  useSharedSettingsSync(settings, setSettings, normalizeSettings);

  useEffect(() => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  }, [settings]);

  // Otra ventana de la app (la de una sesión de Código) guarda el mismo blob: se
  // toma lo que guardó, o el próximo cambio de acá lo pisaría con la copia vieja.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === SETTINGS_STORAGE_KEY) setSettings(readInitialSettings());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Después de guardar (los efectos corren en orden): sólo cuando cambia el personaje o
  // su carcasa, no con cada ajuste — cada aviso hace que el logo y las pantallitas
  // relean el blob.
  useEffect(() => {
    window.dispatchEvent(new Event(EYE_STYLE_CHANGED_EVENT));
  }, [settings.eyeStyle, settings.shellColor]);

  return [settings, setSettings] as const;
}
