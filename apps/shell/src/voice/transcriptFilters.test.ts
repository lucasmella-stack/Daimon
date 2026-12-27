import { describe, expect, it } from 'vitest';

import { cleanTranscript, continuesPartial } from './transcriptFilters.js';
import { isSelfEcho, SELF_ECHO_TAIL_MS } from './transcriptFilters.js';
import { isLikelyHallucination, keepNearestVoice, loudnessDb, worthTranscribing } from './transcriptFilters.js';

describe('cleanTranscript', () => {
  it('saca la etiqueta y deja la frase', () => {
    // El caso real: este texto entró al chat tal cual y abrió un hilo.
    expect(cleanTranscript('[MÚSICA] Hola.')).toBe('Hola.');
  });

  it('descarta el texto que es sólo etiqueta', () => {
    expect(cleanTranscript('[BLANK_AUDIO]')).toBeNull();
    expect(cleanTranscript(' (música de fondo) ')).toBeNull();
  });

  it('descarta lo que queda en puntuación suelta', () => {
    expect(cleanTranscript('[MÚSICA] .')).toBeNull();
    expect(cleanTranscript('¿?')).toBeNull();
  });

  it('deja intacta una frase normal', () => {
    expect(cleanTranscript('  Che, abrime el editor  ')).toBe('Che, abrime el editor');
  });

  it('tolera vacío y nulo', () => {
    expect(cleanTranscript('')).toBeNull();
    expect(cleanTranscript(undefined)).toBeNull();
    expect(cleanTranscript(null)).toBeNull();
  });
});

describe('isSelfEcho', () => {
  it('mientras Daimon habla, lo que oye el micrófono es su propia voz', () => {
    expect(isSelfEcho(1000, Number.POSITIVE_INFINITY, false)).toBe(true);
  });

  it('la cola después de hablar también se descarta; pasada la cola, vuelve a escuchar', () => {
    const stoppedAt = 5000;
    const until = stoppedAt + SELF_ECHO_TAIL_MS;
    expect(isSelfEcho(stoppedAt + 100, until, false)).toBe(true);
    expect(isSelfEcho(until + 1, until, false)).toBe(false);
  });

  it('con interrupción por voz permitida no se descarta nada', () => {
    expect(isSelfEcho(1000, Number.POSITIVE_INFINITY, true)).toBe(false);
  });
});

/**
 * Whisper inventa cuando le llega ruido o silencio. Medido el 29/9 contra el
 * whisper-server de Lucas: 4 s de ruido → "Paz, paz, paz, paz, paz, paz, paz.";
 * silencio → "¡Suscríbete!". Su `no_speech_prob` dio ~0 en los dos: no sirve.
 */
describe('isLikelyHallucination', () => {
  it('la frase en loop que llegó al chat sin que Lucas dijera nada', () => {
    expect(
      isLikelyHallucination(
        'La verdad es que no me ha dado la oportunidad de hacer una receta de la verdad. Si no lo hagas, me lo haré. ' +
          'No me ha dado la oportunidad de hacer una receta de la verdad. Si no lo haré, me lo haré. Si no lo haré, me lo haré.',
      ),
    ).toBe(true);
  });

  it('una palabra repetida sin fin', () => {
    expect(isLikelyHallucination('Paz, paz, paz, paz, paz, paz, paz.')).toBe(true);
  });

  it('las muletillas de subtítulos de YouTube', () => {
    expect(isLikelyHallucination('¡Suscríbete!')).toBe(true);
    expect(isLikelyHallucination('Gracias por ver el video.')).toBe(true);
    expect(isLikelyHallucination('Subtítulos realizados por la comunidad de Amara.org')).toBe(true);
  });

  it('el cierre de un video, que Whisper inventó en la charla de un bot', () => {
    expect(isLikelyHallucination('Puedes ver el video en la descripción.')).toBe(true);
    expect(isLikelyHallucination('Les dejo el link en la descripción.')).toBe(true);
    expect(isLikelyHallucination('No olvides suscribirte y darle like.')).toBe(true);
    expect(isLikelyHallucination('Dale like y activa la campanita.')).toBe(true);
  });

  it('preguntar por una descripción no es un cierre de video', () => {
    expect(isLikelyHallucination('¿Qué dice en la descripción?')).toBe(false);
  });

  it('una descripción dicha en una frase larga de verdad sí pasa', () => {
    expect(
      isLikelyHallucination('Revisá el correo de Stripe y fijate si en la descripción del cobro dice qué dispositivo era.'),
    ).toBe(false);
  });

  it('deja pasar lo que se dice de verdad, aunque repita algo', () => {
    expect(isLikelyHallucination('Hola, hola, ¿me escuchás?')).toBe(false);
    expect(isLikelyHallucination('Abrí el editor y buscá el archivo del chat.')).toBe(false);
    expect(isLikelyHallucination('Sí, sí, dale.')).toBe(false);
    expect(isLikelyHallucination('Suscribite al canal de Daimon cuando lo tengamos, ¿dale?')).toBe(false);
  });
});

describe('worthTranscribing', () => {
  it('un golpe o un ruido corto no se manda a Whisper', () => {
    expect(worthTranscribing({ durationMs: 1200, voicedMs: 60 })).toBe(false);
  });

  it('una palabra corta dicha de verdad sí', () => {
    expect(worthTranscribing({ durationMs: 900, voicedMs: 260 })).toBe(true);
  });

  it('un clip más corto que el mínimo tampoco', () => {
    expect(worthTranscribing({ durationMs: 200, voicedMs: 200 })).toBe(false);
  });
});

// Medido el 17/10 con el micrófono de Daimon (percentil 95 de las ventanas de 8 ms): Lucas
// hablándole al micrófono, −17 dB; su amigo de fondo, −32 dB; el mismo amigo cerca, −16 dB.
describe("keepNearestVoice", () => {
  it("se queda con quien le habla al micrófono y suelta el fondo", () => {
    const parts = [
      { text: "y entonces le dije", levelDb: -32 },
      { text: "Daimon, ¿qué hora es en Madrid?", levelDb: -17 },
      { text: "no sé, che", levelDb: -32 },
    ];
    expect(keepNearestVoice(parts)).toEqual(["Daimon, ¿qué hora es en Madrid?"]);
  });

  it("si nadie habló cerca del micrófono, no queda nada", () => {
    expect(keepNearestVoice([{ text: "mujoles te lleven", levelDb: -33 }])).toEqual([]);
  });

  it("dos voces igual de cerca pasan las dos: el volumen solo no las separa", () => {
    const parts = [
      { text: "hola", levelDb: -17 },
      { text: "chau", levelDb: -16 },
    ];
    expect(keepNearestVoice(parts)).toEqual(["hola", "chau"]);
  });

  it("lo que llega sin medida (otro motor) no se descarta", () => {
    expect(keepNearestVoice([{ text: "sin nivel" }, { text: "fondo", levelDb: -40 }])).toEqual(["sin nivel"]);
  });
});

describe("loudnessDb", () => {
  it("es el percentil 95 de las ventanas, en dB: un golpe suelto no la sube", () => {
    const windows = [...Array<number>(97).fill(0.1), ...Array<number>(3).fill(0.9)];
    expect(loudnessDb(windows)).toBeCloseTo(20 * Math.log10(0.1), 1);
    expect(loudnessDb([])).toBe(-Infinity);
  });
});

describe("isLikelyHallucination · el cierre de video de YouTube", () => {
  it("«y nos vemos en el próximo vídeo» es Whisper rellenando el ruido (17/10)", () => {
    expect(isLikelyHallucination("y nos vemos en el próximo vídeo.")).toBe(true);
    expect(isLikelyHallucination("Hasta en el siguiente video")).toBe(true);
    expect(isLikelyHallucination("nos vemos mañana en la oficina")).toBe(false);
  });
});

describe('cleanTranscript: lo que queda al sacar etiquetas', () => {
  it('no pega las palabras de los dos lados de la etiqueta', () => {
    expect(cleanTranscript('hola[MÚSICA]che')).toBe('hola che');
    expect(cleanTranscript('hola(risas)che')).toBe('hola che');
    expect(cleanTranscript('hola*suspiro*che')).toBe('hola che');
    expect(cleanTranscript('hola   che')).toBe('hola che');
  });

  it('borra también la etiqueta con asteriscos de varias palabras', () => {
    expect(cleanTranscript('*música de fondo* hola')).toBe('hola');
  });

  it('una etiqueta sola no es una frase', () => {
    expect(cleanTranscript('[MÚSICA]')).toBeNull();
  });
});

describe('isLikelyHallucination: los bordes', () => {
  it('tres veces la misma palabra todavía es énfasis; cuatro, un loop', () => {
    expect(isLikelyHallucination('no no no')).toBe(false);
    expect(isLikelyHallucination('no no no no')).toBe(true);
    expect(isLikelyHallucination('uno dos tres cuatro')).toBe(false);
  });

  it('repetir una frase de dos palabras no alcanza; de tres, sí', () => {
    expect(isLikelyHallucination('Hola che. Hola che.')).toBe(false);
    expect(isLikelyHallucination('Hola che vos. Hola che vos.')).toBe(true);
  });

  it('compara sin mayúsculas ni tildes', () => {
    expect(isLikelyHallucination('Qué hacés vos. QUE HACES VOS.')).toBe(true);
  });

  it('una muletilla adentro de una charla larga no la descarta', () => {
    expect(isLikelyHallucination('gracias por ver')).toBe(true);
    expect(isLikelyHallucination('dale gracias por ver el informe que te mandé ayer a la tarde')).toBe(false);
  });
});

describe('loudnessDb y keepNearestVoice: quién le habla al micrófono', () => {
  it('sin nada que medir, o en silencio, es silencio', () => {
    expect(loudnessDb([])).toBe(-Infinity);
    expect(loudnessDb([0, 0])).toBe(-Infinity);
  });

  it('usa el percentil 95, sin importar el orden, y lo da en dB', () => {
    const windows = Array.from({ length: 100 }, (_, i) => (i === 96 ? 1 : 0.1));
    expect(loudnessDb(windows.reverse())).toBeCloseTo(-20);
    expect(loudnessDb([0.1])).toBeCloseTo(-20);
  });

  it('se queda con lo que está cerca de lo más fuerte', () => {
    const parts = [{ text: 'mía', levelDb: -17 }, { text: 'cerca', levelDb: -27 }, { text: 'amigo', levelDb: -28 }];
    expect(keepNearestVoice(parts)).toEqual(['mía', 'cerca']);
  });

  it('el borde de -30 dB todavía cuenta; más bajo, no', () => {
    expect(keepNearestVoice([{ text: 'a', levelDb: -30 }])).toEqual(['a']);
    expect(keepNearestVoice([{ text: 'a', levelDb: -30.5 }])).toEqual([]);
  });

  it('lo que llega sin medida no se descarta ni corre el umbral', () => {
    expect(keepNearestVoice([{ text: 'a' }, { text: 'b', levelDb: -20 }, { text: 'c', levelDb: -40 }])).toEqual(['a', 'b']);
    expect(keepNearestVoice([{ text: 'a' }])).toEqual(['a']);
  });
});

describe('los bordes de lo que vale transcribir', () => {
  it('justo en los mínimos, pasa', () => {
    expect(worthTranscribing({ durationMs: 280, voicedMs: 180 })).toBe(true);
    expect(worthTranscribing({ durationMs: 279, voicedMs: 180 })).toBe(false);
    expect(worthTranscribing({ durationMs: 280, voicedMs: 179 })).toBe(false);
  });

  it('el eco termina justo cuando termina de hablar', () => {
    expect(isSelfEcho(100, 100, false)).toBe(false);
    expect(isSelfEcho(99, 100, false)).toBe(true);
  });
});

describe('continuesPartial', () => {
  const antes = 'Necesito que transcribas lo que voy diciendo';

  it('acepta una corrección del mismo texto, con otros acentos y puntuación', () => {
    expect(continuesPartial('Mira revise el codigo', 'Mirá, revisé el código y encontré')).toBe(true);
  });

  it('acepta que siga creciendo', () => {
    expect(continuesPartial(antes, `${antes} mientras hablo`)).toBe(true);
  });

  it('rechaza un texto que no tiene que ver con el principio', () => {
    expect(continuesPartial(antes, 'la respuesta del servidor con datos viejos')).toBe(false);
  });

  it('rechaza lo que vuelve mucho más corto', () => {
    expect(continuesPartial(antes, 'Necesito')).toBe(false);
  });

  it('sin nada escrito, acepta', () => {
    expect(continuesPartial('', 'Hola')).toBe(true);
  });
});

describe('isLikelyHallucination: lo que inventó con silencio el 1/11/2026', () => {
  it('una dirección web sola no es algo dictado', () => {
    expect(isLikelyHallucination('www.transcripción.com')).toBe(true);
  });

  it('una frase que menciona una web sí', () => {
    expect(isLikelyHallucination('Entrá a www.daimon.soy y mirá la lista')).toBe(false);
  });

  it('los subtítulos de la comunidad de Amara', () => {
    expect(isLikelyHallucination('Subtítulos por la comunidad de Amara.org')).toBe(true);
  });
});

describe('isLikelyHallucination: el loop de a grupos', () => {
  it('«de la de la de la» es un loop', () => {
    expect(isLikelyHallucination('de a cipita de la de la de la de la de la de la')).toBe(true);
  });

  it('repetir un par de veces es hablar normal', () => {
    expect(isLikelyHallucination('de la casa de la abuela, no no, de la otra')).toBe(false);
  });
});
