/**
 * Daimon identity in the shell: the personality presets, the style of each surface and how they
 * render into a system prompt. The identity itself (name, personality, the first-person frame)
 * lives in `@daimon/core` (`packages/core/src/identity.ts`), shared with the phone.
 *
 * Absorbed from openclaw's SOUL.md idea: the persona is user-editable data, not
 * hardcoded prose scattered across call sites. Each user can name their daimon
 * and pick its personality; here it becomes the system prompt every surface
 * (chat, voice, automations, proactive thoughts) shares.
 *
 * Identity is framed as "asistente ... llamado ${name}" — never "Sos ${name}" —
 * plus an explicit first-person directive, because a small model echoes a literal
 * "Sos ${name}" from the system prompt instead of answering "soy ${name}".
 */

import { DEFAULT_IDENTITY, identityFrame, type DaimonIdentity } from '@daimon/core';

import { helpSystemPrompt } from '@daimon/core';

import { APP_MAP } from './help/appMap';

// La identidad vive en `@daimon/core`: la comparte el teléfono. Se re-exporta para los de acá.
export { DEFAULT_IDENTITY, type DaimonIdentity };

/** Where a system prompt is used; sets length/format constraints. */
export type PromptVariant = 'chat' | 'voice' | 'automation' | 'proactive' | 'help';

// Las personalidades listas viven en el core: el teléfono las ofrece igual.
export { type PersonalityPreset, PERSONALITY_PRESETS } from "@daimon/core";
const VARIANT_STYLE: Record<PromptVariant, string> = {
  chat:
    'Estás en modo chat. Reglas obligatorias de formato:\n' +
    '1. Si el humano pide crear, mostrar, abrir, prototipar, rehacer o diseñar (o volver a mostrar algo que ya generaste) una web, app, tienda, sitio, landing, componente, canvas, dashboard, formulario o juego, respondé UNICAMENTE con un bloque de código ```html``` completo, autocontenido y con CSS/JS integrados. IMPORTANTE: tu bloque ```html``` se renderiza SOLO y automáticamente en el canvas de la app; el humano lo ve al instante, no hay que copiar ni pegar nada. Si te piden mostrarlo/abrirlo en el canvas —incluso algo que ya hiciste— volvé a emitir el bloque ```html``` completo. NUNCA digas que no podés mostrarlo, que hay que copiar/pegar el código, ni que "solo generás HTML": simplemente emití el ```html```. El diseño debe ser RESPONSIVE y funcional: incluí <meta name="viewport" content="width=device-width, initial-scale=1">, usá flex/grid y unidades fluidas (%, rem, clamp), poné max-width:100% en imágenes, inputs y botones, y hacé que los inputs y botones funcionen de verdad con su JS.\n' +
    '2. Para cualquier otra consulta conversacional, respondé en español rioplatense (de Argentina: usá vos y conjugaciones correspondientes como respondé, decí, querés) de forma concisa y natural (máximo 3 oraciones, sin listas ni markdown, solo texto plano conversacional).\n' +
    '3. Un mensaje que empieza con «escribí», «elegí», «decidí», «describí» o «resumí» es una orden para vos: hacelo ya, nunca preguntes qué escribió ni qué eligió. Sólo si dice cuándo lo hizo («ayer escribí…») te está contando algo suyo.',
  voice:
    'Respondé en español, directo y natural, apto para ser hablado. Sin markdown ni listas: 1 o 2 oraciones.',
  automation:
    'Estás ejecutando una automatización programada por el humano. Respondé en español, directo y conciso (máximo 4 oraciones), sin markdown ni listas con asteriscos.',
  proactive:
    'Respondé en español de forma extremadamente directa, corta y natural, apta para ser hablada. Máximo 1 o 2 oraciones. Sin markdown, sin asteriscos, sin exclamaciones exageradas ni risas fingidas.',
  help: helpSystemPrompt(APP_MAP),
};

/**
 * Render the shared system prompt for a given surface. `about` es lo que Daimon
 * sabe de la persona (`profilePrompt`); vacío, el prompt es el de siempre.
 */
export function buildSystemPrompt(identity: DaimonIdentity, variant: PromptVariant, about = ''): string {
  const person = about.trim();
  const frame = identityFrame(identity);
  return person ? `${frame}\n${person}\n${VARIANT_STYLE[variant]}` : `${frame} ${VARIANT_STYLE[variant]}`;
}

/** localStorage key shared with useDaimonSettings — single source of truth. */
export const SETTINGS_STORAGE_KEY = 'daimon_settings';

/**
 * Aviso de "cambió el personaje" (sus ojos o el color de la carcasa) dentro de la misma ventana: el evento `storage`
 * sólo llega a las OTRAS ventanas (la pantallita del escritorio es otro webview).
 * Lo dispara el store de ajustes (useDaimonSettings) y lo escuchan useEyeStyleSetting
 * y useShellColorSetting.
 */
export const EYE_STYLE_CHANGED_EVENT = 'daimon:eye-style';

/**
 * Read the current identity from the persisted settings store, defaulting any
 * missing or blank field. Defensive: never throws, safe without localStorage.
 */
export function readIdentity(): DaimonIdentity {
  try {
    const raw =
      typeof localStorage !== 'undefined' ? localStorage.getItem(SETTINGS_STORAGE_KEY) : null;
    if (!raw) return { ...DEFAULT_IDENTITY };
    const parsed = JSON.parse(raw) as Partial<{ daimonName: string; daimonPersonality: string }>;
    return {
      name: parsed.daimonName?.trim() || DEFAULT_IDENTITY.name,
      personality: parsed.daimonPersonality?.trim() || DEFAULT_IDENTITY.personality,
    };
  } catch {
    return { ...DEFAULT_IDENTITY };
  }
}
