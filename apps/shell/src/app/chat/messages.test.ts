import { describe, expect, it } from 'vitest';

import { extractArtifacts } from '../../components/chat/artifacts';

import {
  PRIVATE_REPLY_PLACEHOLDER,
  assistantMessage,
  forRemembering,
  getMessageText,
  isFromPrivateReply,
  normalizePrivate,
  withoutImages,
} from './messages';

describe('getMessageText', () => {
  it('devuelve el string tal cual', () => {
    expect(getMessageText('Hola Lucas')).toBe('Hola Lucas');
    expect(getMessageText('')).toBe('');
  });

  it('concatena las partes de texto e ignora las imágenes', () => {
    expect(
      getMessageText([
        { type: 'text', text: 'Mirá ' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } },
        { type: 'text', text: 'esta captura' },
      ]),
    ).toBe('Mirá esta captura');
  });

  it('un mensaje que es sólo imagen da texto vacío, no "undefined"', () => {
    expect(getMessageText([{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }])).toBe('');
    expect(getMessageText([{ type: 'text' }])).toBe('');
    expect(getMessageText([])).toBe('');
  });
});

describe('withoutImages', () => {
  it('guarda el texto y deja una marca donde había una imagen', async () => {
    const { withoutImages } = await import('./messages');
    const out = withoutImages({
      role: 'user',
      content: [
        { type: 'text', text: '¿qué ves?' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } },
      ],
    });
    expect(out.content).toBe('¿qué ves? [imagen]');
  });

  it('un mensaje de texto queda igual', async () => {
    const { withoutImages } = await import('./messages');
    const msg = { role: 'assistant' as const, content: 'hola' };
    expect(withoutImages(msg)).toBe(msg);
  });
});

describe('una respuesta armada con datos privados', () => {
  it('queda marcada cuando el host avisa que el turno llevó datos privados', () => {
    const message = assistantMessage('Criás alpacas.', null, { source: 'local', usedPrivate: true });
    expect(message).toMatchObject({ role: 'assistant', content: 'Criás alpacas.', private: true });
    expect(typeof message.timestamp).toBe('number');
  });

  it('sin ese aviso no lleva la marca: ni en false', () => {
    expect('private' in assistantMessage('Hola.', null, { source: 'cloud', usedPrivate: false })).toBe(false);
    expect('private' in assistantMessage('Hola.', null, null)).toBe(false);
  });

  // Review Focus 6: la conversación se guarda sin imágenes; la marca tiene que sobrevivir.
  it('la marca sobrevive a guardar la conversación', () => {
    const stored = withoutImages(assistantMessage('Criás alpacas.', null, { source: 'local', usedPrivate: true }));
    expect(JSON.parse(JSON.stringify(stored)).private).toBe(true);
  });

  it('al mandar a recordar, lo privado va con una marca y lo demás con su texto', () => {
    expect(
      forRemembering([
        { role: 'user', content: '¿qué crío?' },
        { role: 'assistant', content: 'Criás alpacas.', private: true },
        { role: 'user', content: [{ type: 'text', text: 'gracias' }] },
      ]),
    ).toEqual([
      { role: 'user', content: '¿qué crío?' },
      { role: 'assistant', content: PRIVATE_REPLY_PLACEHOLDER },
      { role: 'user', content: 'gracias' },
    ]);
  });
});

describe('normalizePrivate', () => {
  it.each([
    [true, true],
    ['true', true],
    [1, true],
    ['false', true],
    [null, true],
    [false, false],
    [undefined, false],
  ])('una marca guardada como %o queda puesta: %o', (stored, marked) => {
    const message = normalizePrivate({ role: 'assistant', content: 'x', private: stored } as never);
    expect(message.private === true).toBe(marked);
    if (!marked) expect('private' in message).toBe(false);
    expect(message.content).toBe('x');
  });

  it('un mensaje sin marca queda igual', () => {
    const message = { role: 'assistant' as const, content: 'x', timestamp: 3 };
    expect(normalizePrivate(message)).toEqual(message);
  });
});

describe('isFromPrivateReply', () => {
  const html = '```html\n<!DOCTYPE html><html><body><h1>Alpacas</h1></body></html>\n```';

  it('dice si un artefacto sale de una respuesta marcada como privada', () => {
    const history = [
      { role: 'user' as const, content: 'hacé una web' },
      { role: 'assistant' as const, content: html, private: true },
    ];
    const [artifact] = extractArtifacts(html);
    expect(artifact).toBeDefined();
    expect(isFromPrivateReply(history, artifact!.id)).toBe(true);
    expect(isFromPrivateReply([{ ...history[1]!, private: undefined }], artifact!.id)).toBe(false);
    expect(isFromPrivateReply(history, 'otro-id')).toBe(false);
  });
});
