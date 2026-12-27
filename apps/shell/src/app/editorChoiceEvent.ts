/**
 * Lo que eligió el editor (un programa como Claude Code, o el Equipo) cambia en su selector y se lee
 * en otro lado (el estado del Cerebro). Guardarlo avisa con este evento; quien lo muestra lo relee.
 */
export const EDITOR_CHOICE_EVENT = 'daimon-editor-choice';

export function announceEditorChoice(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EDITOR_CHOICE_EVENT));
}
