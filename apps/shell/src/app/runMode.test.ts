import { describe, expect, it } from 'vitest';

import { acceptsPrevious, runModeFor } from './runMode';

describe('runModeFor: una pregunta en el Editor no arma el equipo', () => {
  it('la pregunta que tardó 11 minutos el 19/11 sale como Consulta', () => {
    const text = '¿Qué hace el archivo scripts/daimon? Explicalo en tres líneas, sin cambiar nada.';
    expect(runModeFor(text, 'auto')).toBe('ask');
    expect(runModeFor(text, 'manual')).toBe('ask');
    expect(runModeFor(text, 'plan')).toBe('ask');
  });

  it('un pedido de cambio respeta el modo elegido', () => {
    expect(runModeFor('Arreglá el login', 'auto')).toBe('auto');
    expect(runModeFor('Agregá un test al parser', 'manual')).toBe('manual');
    expect(runModeFor('Refactorizá el módulo de voz', 'plan')).toBe('plan');
  });

  // 8/12: «que haga lo que se le ordene». Sin una orden de cambiar, se lee y se contesta.
  it('ante la duda es una consulta; con una orden, el modo elegido', () => {
    expect(runModeFor('el botón de guardar', 'auto')).toBe('ask');
    expect(runModeFor('arreglá el botón de guardar', 'auto')).toBe('auto');
  });

  it('un saludo o un agradecimiento no lee el repo, esté el modo que esté', () => {
    for (const mode of ['auto', 'manual', 'plan', 'ask'] as const) {
      expect(runModeFor('hola', mode)).toBe('talk');
      expect(runModeFor('¡Muchas gracias!', mode)).toBe('talk');
    }
    // Con algo para hacer deja de ser un saludo.
    expect(runModeFor('hola, arreglá el login', 'auto')).toBe('auto');
    expect(runModeFor('hola, ¿qué hace main.py?', 'auto')).toBe('ask');
  });

  it('Consulta elegida a mano se queda en Consulta aunque suene a cambio', () => {
    expect(runModeFor('Arreglá el login', 'ask')).toBe('ask');
  });

// Lucas, 30/11 y 1/12: «¿por?» después de una respuesta salió a leer el repositorio sin saber de qué
// se hablaba. Una pregunta que sólo señala lo anterior se contesta con lo conversado.
describe('una pregunta corta que sigue el hilo es charla, no una consulta al repositorio', () => {
  const FOLLOW_UPS = ['¿por?', '¿Por qué?', '¿y eso?', '¿cómo?', '¿seguro?', 'explicame mejor', '¿a qué te referís?',
    '¿por qué no?', 'dame un ejemplo', 'más corto', '¿cuál?', '¿en serio?', '¿y entonces?', 'no entendí'];

  it('con una respuesta antes, sale como charla en cualquier modo', () => {
    for (const text of FOLLOW_UPS) {
      for (const mode of ['auto', 'manual', 'plan', 'ask'] as const) {
        expect(runModeFor(text, mode, true), text).toBe('talk');
      }
    }
  });

  it('sin nada antes no hay hilo que seguir: es una consulta, como siempre', () => {
    for (const text of ['¿por?', '¿por qué no?', 'explicame mejor']) expect(runModeFor(text, 'auto', false), text).toBe('ask');
  });

  it('si nombra algo del repositorio, lo lee aunque sea corta y haya hilo', () => {
    for (const text of ['¿hay tests?', '¿qué hace main.py?', '¿dónde está el login?', '¿por qué falla el build?',
      'explicame el parser', '¿y el archivo src/app.ts?']) {
      expect(runModeFor(text, 'auto', true), text).toBe('ask');
    }
  });

  it('un pedido de cambio sigue siendo un cambio', () => {
    expect(runModeFor('arreglalo', 'auto', true)).toBe('auto');
    expect(runModeFor('cambialo por eso', 'manual', true)).toBe('manual');
  });
});

describe('«dale» después de una respuesta acepta lo que el agente propuso', () => {
  it('con una respuesta antes, sale con el modo elegido y no como saludo', () => {
    for (const text of ['dale', 'Dale!', 'sí', 'ok', 'sí, dale', 'dale, hacelo', 'ok daimon']) {
      expect(acceptsPrevious(text, true)).toBe(true);
      expect(runModeFor(text, 'auto', true)).toBe('auto');
      expect(runModeFor(text, 'manual', true)).toBe('manual');
    }
  });

  it('sin nada antes en la sesión sigue siendo un saludo', () => {
    expect(acceptsPrevious('dale', false)).toBe(false);
    expect(runModeFor('dale', 'auto', false)).toBe('talk');
    expect(runModeFor('ok', 'auto')).toBe('talk');
  });

  it('un elogio o un gracias no aceptan nada', () => {
    for (const text of ['gracias', 'genial', 'perfecto', 'joya', 'hola', 'dale gracias']) {
      expect(acceptsPrevious(text, true)).toBe(false);
      expect(runModeFor(text, 'auto', true)).toBe('talk');
    }
  });

  it('con algo más que el sí, manda lo que dice el texto', () => {
    expect(acceptsPrevious('dale, pero sin tocar los tests', true)).toBe(false);
    expect(acceptsPrevious('sí, ¿y qué más falta?', true)).toBe(false);
  });
});
});
