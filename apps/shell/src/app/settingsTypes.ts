/**
 * La forma de la configuración del shell.
 *
 * Vive acá y no en un componente porque la importan hooks y utilidades puras
 * (`useDaimonSettings`, `defaults.ts`, `onboarding.ts`): un tipo no puede
 * depender de que exista una pantalla.
 */
import type { CompanionActLevel, CompanionReply } from "./companion";
import type { PersonProfile } from './profile';
import type { EditorThemeSetting, UiFont } from './themes';
import type { ApiKeyConfig } from './models';
import type { SweepSound } from './ringtones';
import type { EyeStyleId } from '../components/avatar/eyes';
import type { ShellColorId } from '../components/avatar/shells';

export type DockedCorner = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';

/** Kinds of system-grounded proposals daimon can scan for. */
/** `pc`: los avisos del traje en el monitorcito (motores caídos o lentos, la nube). */
export type ProposalTypeId = 'cleanup' | 'repos' | 'system' | 'drivers' | 'pc';

export interface ProposalTypeConfig {
  /** Whether daimon scans for and suggests this kind of proposal. */
  enabled: boolean;
  /** Whether daimon may run the proposal's action (after you confirm), vs only suggest. */
  canExecute: boolean;
}

export interface DaimonSettings {
  daimonName: string;
  daimonPersonality: string;
  identityOnboarded: boolean;
  proactiveEnabled: boolean;
  proactiveInterval: number;
  proactiveNotificationTtl: number;
  proposalTypes: Record<ProposalTypeId, ProposalTypeConfig>;
  bubbleDockedCorner: DockedCorner;
  editorTheme: EditorThemeSetting;
  /** Fuente de la interfaz (cuerpo y títulos); el código sigue en monospace. */
  uiFont: UiFont;
  /** Tamaño de la letra en porcentaje (`FONT_SCALES`). */
  fontScale: number;
  nightStartHour: number;
  nightEndHour: number;
  /** El personaje: la forma de los ojos y su color fijo (`EYE_STYLE_PALETTES`). */
  eyeStyle: EyeStyleId;
  /** El color de la carcasa del monitor (`SHELL_COLORS`). */
  shellColor: ShellColorId;
  /** Color de la interfaz: tinte, acentos y la palabra daimon (misma escala que
   *  la rotación del tono). `null` = blanco y negro, los grises originales sin tinte. */
  uiHue: number | null;
  localModel?: string;
  chatModel?: string;
  radarSweepSound: SweepSound;
  apiKeys: ApiKeyConfig;
  modelMode: 'local' | 'cloud';
  cloudModel?: string;
  /** Persisted active voice profile id (so the chosen voice survives reloads). */
  voiceProfileId?: string;
  /** Ya se pasó una vez de Marvin XTTS a Marvin en Piper (29/9/2026): no se repite. */
  voicePiperMigrated?: boolean;
  uiFontDaimonMigrated?: boolean;
  /** Keep the mic open while Daimon speaks (only with headphones / real echo cancellation). */
  voiceBargeIn?: boolean;
  /** La voz de nube puede decir las respuestas armadas con datos privados. Sólo `true` lo permite. */
  cloudVoiceSpeaksPrivate?: boolean;
  /** Dónde aparece Daimon cuando pedís ayuda (el botón "?"). */
  helpCorner?: HelpCorner;
  /** Cómo contesta cuando te acompaña en la pantallita: por voz o por escrito. */
  companionReply?: CompanionReply;
  /** Que arregle lo que le señalás con el mouse y el teclado (manos afuera). Apagado por defecto. */
  companionHands?: boolean;
  /** Cuánto pregunta antes de actuar (D3). */
  companionActLevel?: CompanionActLevel;
  /** La ficha: lo que Daimon sabe de la persona, con un candado por dato (`app/profile.ts`). */
  profile: PersonProfile;
}

export interface PendingTask {
  id: string;
  title: string;
  description: string;
  status: "pending" | "accepted" | "running" | "completed";
  /** Scanner that produced this task; lets the shell enforce its permission. */
  proposalType?: ProposalTypeId;
  /** True only when the host owns a safe, concrete action for this proposal. */
  executable?: boolean;
}

export type HelpCorner = 'bottom-right' | 'bottom-left';
