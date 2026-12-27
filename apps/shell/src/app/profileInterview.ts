/**
 * Las preguntas de "Daimon pregunta" (etapa 3 del recorrido de Ajustes) y su recorrido.
 *
 * Son fijas, un solo juego (decisión de Lucas, 15/10/2026): funcionan el primer día,
 * sin modelo andando. Una por cada casillero de la ficha (`PROFILE_FIELDS`); "tu
 * semana" no se conversa. Sin React: el estado es un valor y cada paso devuelve otro.
 */
import { MAX_PROFILE_ENTRY_CHARS, PROFILE_FIELDS, type ProfileFieldId } from './profile';

/** Lo que Daimon dice antes de la primera pregunta, una vez (§4.4 de la spec). */
export const INTERVIEW_INTRO =
  'Te voy a hacer cuatro preguntas para conocerte. Lo que me cuentes lo voy a usar en cada ' +
  'conversación; lo que marques con candado queda sólo para los modelos de tu máquina.';

export const INTERVIEW_QUESTIONS: Record<ProfileFieldId, string> = {
  work: 'Contame a qué te dedicás: tu trabajo, tus proyectos, lo que te ocupa los días.',
  help: '¿En qué querés que te ayude? Lo que más te serviría tener a mano.',
  explain: '¿Cómo te gusta que te explique las cosas? Corto y al grano, con ejemplos, paso a paso…',
  grow: '¿En qué querés crecer? Algo que estés aprendiendo o quieras mejorar.',
};

export type InterviewStage = 'intro' | 'question' | 'review';

export interface InterviewState {
  stage: InterviewStage;
  /** La pregunta abierta (índice en `PROFILE_FIELDS`). */
  index: number;
  /** Lo contestado hasta ahora, ya resumido o tal cual. Lo salteado queda vacío. */
  answers: Record<ProfileFieldId, string>;
}

export function startInterview(current: Partial<Record<ProfileFieldId, string>> = {}): InterviewState {
  const answers = {} as Record<ProfileFieldId, string>;
  for (const field of PROFILE_FIELDS) answers[field.id] = current[field.id] ?? '';
  return { stage: 'intro', index: 0, answers };
}

export function currentField(state: InterviewState): ProfileFieldId {
  return PROFILE_FIELDS[Math.min(state.index, PROFILE_FIELDS.length - 1)]!.id;
}

/** Del aviso a la primera pregunta. */
export function begin(state: InterviewState): InterviewState {
  return { ...state, stage: 'question', index: 0 };
}

function next(state: InterviewState): InterviewState {
  const index = state.index + 1;
  return index >= PROFILE_FIELDS.length ? { ...state, stage: 'review', index: PROFILE_FIELDS.length - 1 } : { ...state, index };
}

/** Guarda la respuesta a la pregunta abierta (recortada al largo de la ficha) y pasa a la que sigue. */
export function answer(state: InterviewState, text: string): InterviewState {
  if (state.stage !== 'question') return state;
  const clean = text.trim().slice(0, MAX_PROFILE_ENTRY_CHARS);
  return next({ ...state, answers: { ...state.answers, [currentField(state)]: clean } });
}

/** Saltea la pregunta: lo que el casillero ya tenía queda como estaba. */
export function skip(state: InterviewState): InterviewState {
  return state.stage === 'question' ? next(state) : state;
}

/** Vuelve a la pregunta anterior (desde la revisión, a la última). */
export function back(state: InterviewState): InterviewState {
  if (state.stage === 'review') return { ...state, stage: 'question', index: PROFILE_FIELDS.length - 1 };
  if (state.stage === 'question' && state.index > 0) return { ...state, index: state.index - 1 };
  return state;
}
