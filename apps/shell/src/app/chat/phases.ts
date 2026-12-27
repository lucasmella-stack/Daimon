export type ChatTurnPhase =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'routing'
  | 'local_thinking'
  | 'rag_retrieving'
  | 'quality_gate'
  | 'cloud_escalating'
  | 'cloud_thinking'
  | 'speaking'
  | 'complete'
  | 'error';

const PHASE_LABELS: Record<ChatTurnPhase, string> = {
  idle: 'Listo',
  listening: 'Escuchando',
  transcribing: 'Transcribiendo',
  routing: 'Preparando contexto',
  local_thinking: 'Pensando',
  rag_retrieving: 'Buscando en el proyecto',
  quality_gate: 'Evaluando calidad',
  cloud_escalating: 'Escalando a nube',
  cloud_thinking: 'Pensando',
  speaking: 'Hablando',
  complete: 'Respuesta lista',
  error: 'Error en el turno',
};

export function chatPhaseLabel(phase: ChatTurnPhase, _localModel?: string): string {
  return PHASE_LABELS[phase];
}

/**
 * La tabla de etiquetas es también la lista blanca de fases: el host manda la
 * fase como string suelto y sólo aceptamos las que sabemos mostrar.
 */
export function normalizePhase(value: unknown): ChatTurnPhase | null {
  if (typeof value !== 'string') return null;
  return value in PHASE_LABELS ? (value as ChatTurnPhase) : null;
}
