import { describe, expect, it } from 'vitest';

import { chatPhaseLabel, normalizePhase, type ChatTurnPhase } from './phases';

const ALL_PHASES: ChatTurnPhase[] = [
  'idle',
  'listening',
  'transcribing',
  'routing',
  'local_thinking',
  'quality_gate',
  'cloud_escalating',
  'cloud_thinking',
  'speaking',
  'complete',
  'error',
];

describe('chatPhaseLabel', () => {
  it('tiene etiqueta en español para toda fase, sin undefined en pantalla', () => {
    for (const phase of ALL_PHASES) {
      expect(chatPhaseLabel(phase)).toBeTruthy();
      expect(chatPhaseLabel(phase)).not.toContain('undefined');
    }
    expect(chatPhaseLabel('idle')).toBe('Listo');
    expect(chatPhaseLabel('cloud_escalating')).toBe('Escalando a nube');
  });

  it('local y nube "pensando" se muestran igual: el modelo no se filtra a la UI', () => {
    expect(chatPhaseLabel('local_thinking')).toBe(chatPhaseLabel('cloud_thinking'));
    expect(chatPhaseLabel('local_thinking', 'qwen3-vl-30b')).toBe(chatPhaseLabel('local_thinking'));
  });
});

describe('normalizePhase', () => {
  it('acepta exactamente las fases conocidas', () => {
    for (const phase of ALL_PHASES) {
      expect(normalizePhase(phase)).toBe(phase);
    }
  });

  it('rechaza lo que no es una fase', () => {
    for (const value of ['', 'thinking', 'IDLE', 'complete ', null, undefined, 3, {}, ['idle']]) {
      expect(normalizePhase(value)).toBeNull();
    }
  });

  it('BUG CONOCIDO (no tocado en este refactor): el `in` ve el prototipo', () => {
    // `value in PHASE_LABELS` recorre la cadena de prototipos, así que un
    // "phase": "toString" del host pasa el filtro y llega a la UI como fase
    // válida, con `chatPhaseLabel` devolviendo la función toString.
    // Se deja fijado el comportamiento actual para que el arreglo
    // (Object.hasOwn / Object.create(null)) tenga que actualizar este test.
    expect(normalizePhase('toString')).toBe('toString');
    expect(normalizePhase('constructor')).toBe('constructor');
  });
});
