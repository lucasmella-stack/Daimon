import { describe, expect, it } from 'vitest';

import { textForSpeech } from './speechText';
import { ALL_FILLERS, fillerKindFor, pickFiller } from './thinkingFillers';

describe('frases de espera', () => {
  it('se dicen tal cual se grabaron: la limpieza para la voz no las cambia', () => {
    for (const phrase of ALL_FILLERS) expect(textForSpeech(phrase)).toBe(phrase);
  });

  it('no repite la última que dijo', () => {
    const ready = ['Una.', 'Otra.'];
    for (let i = 0; i < 10; i += 1) expect(pickFiller(ready, 'Una.', () => i / 10)).toBe('Otra.');
  });

  it('con una sola lista la repite, y sin ninguna no dice nada', () => {
    expect(pickFiller(['Una.'], 'Una.')).toBe('Una.');
    expect(pickFiller([], null)).toBeNull();
  });
});

describe('la frase de espera según lo que pediste (20/12)', () => {
  // Lucas: «cuando le digo hola, es innecesario que diga "a ver, dejame pensarlo"».
  it.each(['Hola.', 'Hola, ¿cómo estás?', 'Gracias', 'Buen día', 'Dale', 'Chau, nos vemos.'])(
    '«%s» no lleva frase de espera',
    (text) => expect(fillerKindFor(text)).toBeNull(),
  );

  it.each([
    ['Abrí internet por favor y buscá YouTube.', 'search'],
    ['Averiguame el clima de mañana', 'search'],
    ['Mandale un mail a Juan diciendo que llego tarde', 'do'],
    ['Anotá que mañana tengo dentista', 'do'],
    ['¿Qué opinás?', 'think'],
    ['Explicame cómo funciona un motor de combustión', 'think'],
  ] as const)('«%s» lleva una frase de %s', (text, kind) => expect(fillerKindFor(text)).toBe(kind));
});
