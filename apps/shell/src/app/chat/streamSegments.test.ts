import { describe, expect, it } from 'vitest';

import { extractStreamingSegment } from './streamSegments';

/**
 * Réplica exacta del loop que corre `useChat.send`: drena el buffer emitiendo
 * trozos hablables. Está acá para poder exigir el invariante que sostiene la
 * voz —lo que se streamea se habla una sola vez y en orden— sin montar el hook.
 */
function drain(text: string, chunkSize: number): string[] {
  const spoken: string[] = [];
  let buffer = '';
  let cursor = 0;
  const emit = (force: boolean) => {
    while (cursor < buffer.length) {
      const segment = extractStreamingSegment(buffer.slice(cursor), force, cursor === 0);
      if (!segment) break;
      cursor += segment.advance;
      spoken.push(segment.text);
    }
  };

  for (let i = 0; i < text.length; i += chunkSize) {
    buffer += text.slice(i, i + chunkSize);
    emit(false);
  }
  emit(true);
  return spoken;
}

// Respuesta real del host local (127.0.0.1:8180, qwen3-vl-30b) capturada el
// 2026-09-06: sirve de fixture para que el corte se pruebe contra prosa de
// verdad y no contra frases de laboratorio.
const LIVE_REPLY =
  'Un daimon es una entidad espiritual o una forma de conciencia que acompaña a una persona, '
  + 'a menudo como guía o reflejo de su ser interior. En el contexto de la filosofía o la mitología, '
  + 'puede ser algo así como un alma gemela o un compañero invisible que influye en nuestras decisiones y caminos.';

describe('extractStreamingSegment', () => {
  it('corta en la oración completa y deja el resto en el buffer', () => {
    const segment = extractStreamingSegment('Hola Lucas, todo bien. Y vos?', false);

    expect(segment).toEqual({ text: 'Hola Lucas, todo bien.', advance: 22 });
  });

  it('cae a la cláusula cuando todavía no hay punto', () => {
    const segment = extractStreamingSegment('Primero preparamos el contexto, después hablamos', false);

    expect(segment).toEqual({ text: 'Primero preparamos el contexto,', advance: 31 });
  });

  it('no corta comas demasiado tempranas: una cláusula corta suena picada', () => {
    expect(extractStreamingSegment('Mirá Lucas, esto es corto', false)).toBeNull();
  });

  it('no corta un punto pegado a un número (3.5 no es fin de oración)', () => {
    expect(extractStreamingSegment('La version actual es 3.5 y sigue', false)).toBeNull();
  });

  it('espera a tener suficiente texto antes de emitir nada', () => {
    expect(extractStreamingSegment('Hola', false)).toBeNull();
    expect(extractStreamingSegment('Hola de nuevo', false)).toBeNull();
  });

  it('acepta … y \\n como fin de oración', () => {
    expect(extractStreamingSegment('Estaba pensando algo… y bueno', false)).toEqual({
      text: 'Estaba pensando algo…',
      advance: 21,
    });
    expect(extractStreamingSegment('Primer punto del plan\n\nsegundo punto', false)).toEqual({
      text: 'Primer punto del plan',
      advance: 22,
    });
  });

  it('normaliza los espacios del trozo hablado pero no los descuenta del avance', () => {
    const slice = '  Hola   Lucas,  todo bien. Y vos?';
    const segment = extractStreamingSegment(slice, false);

    expect(segment?.text).toBe('Hola Lucas, todo bien.');
    // El avance es sobre el texto crudo: el cursor del buffer cuenta caracteres reales.
    expect(slice.slice(0, segment?.advance)).toBe('  Hola   Lucas,  todo bien.');
  });

  it('el \\n sólo termina la oración si viene seguido de otro espacio', () => {
    // Comportamiento actual, fijado a propósito: el lookahead `(?=\s|$)` exige
    // espacio DESPUÉS del terminador, así que un renglón de lista markdown
    // ("...\n- item") no corta ahí y espera al siguiente corte.
    expect(extractStreamingSegment('Primer item de la lista\n- segundo', false)).toBeNull();
    expect(extractStreamingSegment('Primer item de la lista\n  - segundo', false)).toEqual({
      text: 'Primer item de la lista',
      advance: 24,
    });
  });

  it('cuando el párrafo se hace largo sin puntuación corta en un espacio, nunca a mitad de palabra', () => {
    const slice =
      'esta oracion sigue y sigue sin ningun signo de puntuacion que permita cortarla '
      + 'de manera limpia asi que hay que partirla igual';
    const segment = extractStreamingSegment(slice, false);

    expect(segment).not.toBeNull();
    expect(segment!.advance).toBeLessThanOrEqual(96);
    expect(segment!.text.length).toBeGreaterThanOrEqual(20);
    // El corte cae en un espacio: si cayera dentro de una palabra el TTS la partiría.
    expect(slice.slice(0, segment!.advance)).toMatch(/\s$/);
    expect(segment!.text).toBe(slice.slice(0, segment!.advance).trim());
  });

  it('sin force, un texto corto sin puntuación no se emite', () => {
    expect(extractStreamingSegment('todavia no hay nada que cortar', false)).toBeNull();
  });

  it('con force emite la cola aunque no cierre oración', () => {
    expect(extractStreamingSegment('y listo', true)).toEqual({ text: 'y listo', advance: 7 });
  });

  it('con force ignora una cola que es sólo espacios', () => {
    expect(extractStreamingSegment('   \n ', true)).toBeNull();
  });

  it('habla la respuesta real del host entera, una sola vez y en orden', () => {
    for (const chunkSize of [1, 3, 17, LIVE_REPLY.length]) {
      const spoken = drain(LIVE_REPLY, chunkSize);

      expect(spoken.every((piece) => piece.length > 0)).toBe(true);
      expect(spoken.join(' ')).toBe(LIVE_REPLY);
    }
  });

  it('empieza a hablar antes de que termine la respuesta', () => {
    // Media respuesta ya alcanza para el primer trozo: eso es lo que hace que
    // la voz arranque temprano en vez de esperar el turno completo.
    const half = LIVE_REPLY.slice(0, Math.floor(LIVE_REPLY.length / 2));

    expect(drain(half, 5).length).toBeGreaterThan(0);
  });

  // 17/10: la voz sonaba entrecortada. Cada trozo lo entona Piper como una oración entera
  // (cierre y pausa), y se cortaba en cada coma y cada 72 caracteres. A/B de oído de Lucas:
  // por oraciones enteras suena mejor.
  const DAIMON_REPLY =
    'Daimon es tu asistente personal local-first: un LLM grande que corre en tu propia máquina, '
    + 'con un auxiliar chico que lo acompaña y la nube solo como opción si vos la habilitás. '
    + 'Tiene memoria persistente entre sesiones, voz y oído, y manos digitales (browser, computer, code) '
    + 'que coordina el Agent Kernel como un solo cuerpo. '
    + 'No es estático: aprende de tus correcciones, se mejora con el uso y todo dominio que ejerce termina en verificación.';

  it('después del primer trozo sólo corta en oraciones enteras, nunca a mitad de frase', () => {
    for (const chunkSize of [1, 3, 17]) {
      const spoken = drain(DAIMON_REPLY, chunkSize);

      // El primero puede ser una cláusula, para que la voz arranque rápido.
      expect(spoken[0]).toBe('Daimon es tu asistente personal local-first:');
      // Del segundo en adelante, cada trozo cierra oración.
      for (const piece of spoken.slice(1)) expect(piece).toMatch(/[.!?…]$/);
      expect(spoken).toHaveLength(4);
      expect(spoken.join(' ')).toBe(DAIMON_REPLY);
    }
  });

  it('una oración larguísima sin punto igual se corta, en una coma, para no esperar para siempre', () => {
    const long = 'Primero una frase corta. ' + Array.from({ length: 30 }, (_, i) => `parte ${i}, sigue`).join(' ');
    const pieces: string[] = [];
    let cursor = 0;
    for (let size = 0; size <= long.length; size += 4) {
      const buffer = long.slice(0, size);
      for (;;) {
        const segment = extractStreamingSegment(buffer.slice(cursor), false, cursor === 0);
        if (!segment) break;
        cursor += segment.advance;
        pieces.push(segment.text);
      }
    }

    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.slice(1).every((piece) => piece.endsWith(',') && piece.length >= 160)).toBe(true);
  });
});

