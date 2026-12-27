import { describe, expect, it } from 'vitest';
import { splitLaughter } from './laughter.js';

describe('splitLaughter', () => {
  it('deja igual una frase sin risa', () => {
    expect(splitLaughter('Hola, ¿cómo andás?')).toEqual([{ kind: 'text', text: 'Hola, ¿cómo andás?' }]);
  });

  it('separa la risa del texto que la rodea', () => {
    expect(splitLaughter('¡Jajaja! Qué bueno eso.')).toEqual([
      { kind: 'laugh' },
      { kind: 'text', text: 'Qué bueno eso.' },
    ]);
  });

  it('reconoce las formas comunes de reírse por escrito', () => {
    for (const laugh of ['jaja', 'JAJAJA', 'jajajá', 'jeje', 'jejeje', 'jiji', 'haha', 'jsjs', 'jajsjs', '😂', '🤣']) {
      expect(splitLaughter(`Dale ${laugh} listo`), laugh).toEqual([
        { kind: 'text', text: 'Dale' },
        { kind: 'laugh' },
        { kind: 'text', text: 'listo' },
      ]);
    }
  });

  it('junta varias risas seguidas en una sola', () => {
    expect(splitLaughter('jaja 😂 jajaja, me mataste')).toEqual([
      { kind: 'laugh' },
      { kind: 'text', text: 'me mataste' },
    ]);
  });

  it('no confunde palabras que empiezan como una risa', () => {
    for (const word of ['Jamás', 'jarra', 'ja', 'hachas', 'Jay', 'jaula', 'Jajarí', 'Jejeto']) {
      expect(splitLaughter(word), word).toEqual([{ kind: 'text', text: word }]);
    }
  });

  it('una respuesta que es sólo risa es sólo la risa', () => {
    expect(splitLaughter('Jajajaja')).toEqual([{ kind: 'laugh' }]);
  });
});
