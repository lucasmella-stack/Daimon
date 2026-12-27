/**
 * Los pasos de Ajustes, en el orden en que se recorren
 * («ajustes-recorrido» §3). El orden es el recorrido:
 * el compañero va primero porque es él quien después pregunta por la persona.
 *
 * Vive aparte del modal porque el primer arranque va a caminar estos mismos
 * pasos (etapa 4 del spec).
 */
export const SETTINGS_STEPS = [
  { id: 'companion', label: 'Tu compañero' },
  { id: 'you', label: 'Vos' },
  { id: 'talk', label: 'Cómo te habla' },
  { id: 'own', label: 'Proactividad' },
  { id: 'app', label: 'La app' },
] as const;

export type SettingsStep = (typeof SETTINGS_STEPS)[number]['id'];
