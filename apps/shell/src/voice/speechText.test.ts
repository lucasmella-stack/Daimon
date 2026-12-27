import { describe, expect, it } from 'vitest';

import { textForSpeech } from './speechText.js';

describe('textForSpeech', () => {
  it('saca el emoji y deja la frase', () => {
    // El caso real: Daimon contestó esto y la voz balbuceaba al final.
    expect(textForSpeech('¡Hola! ¿Qué onda, cómo te va? 😊')).toBe('¡Hola! ¿Qué onda, cómo te va?');
  });

  it('saca emojis compuestos (piel, banderas, ZWJ)', () => {
    expect(textForSpeech('Listo 👍🏽 y 👨‍💻 arrancamos 🇦🇷')).toBe('Listo y arrancamos');
  });

  it('devuelve null si era sólo un emoji', () => {
    expect(textForSpeech('🎉')).toBeNull();
    expect(textForSpeech('   ')).toBeNull();
  });

  it('limpia el markdown que se leería en voz alta', () => {
    expect(textForSpeech('**Importante**: revisá el `config`')).toBe('Importante: revisá el config');
    expect(textForSpeech('- primero\n- segundo')).toBe('primero segundo');
  });

  it('dice el texto del enlace, nunca la URL', () => {
    expect(textForSpeech('Mirá [la guía](https://ejemplo.com/x?y=1)')).toBe('Mirá la guía');
    expect(textForSpeech('Está en https://ejemplo.com/x')).toBe('Está en');
  });

  it('no toca una frase normal', () => {
    expect(textForSpeech('Perfecto, ya lo tengo listo.')).toBe('Perfecto, ya lo tengo listo.');
  });
});
