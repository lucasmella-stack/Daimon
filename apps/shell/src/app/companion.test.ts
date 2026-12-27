// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { SETTINGS_STORAGE_KEY } from './identity';
import { COMPANION_REPLY_OPTIONS, companionToggle, isCompanionReply, readCompanionReply } from './companion';

afterEach(() => localStorage.clear());

describe('companion: cómo contesta Daimon cuando te acompaña', () => {
  it('sin nada elegido contesta por voz', () => {
    expect(readCompanionReply()).toBe('voice');
  });

  // Lo guarda la app (useDaimonSettings); la pantallita, que es otra ventana, lo lee de ahí.
  it('lee lo que la app dejó en los ajustes compartidos', () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ eyeStyle: 'auro', companionReply: 'text' }));
    expect(readCompanionReply()).toBe('text');
  });

  it('un valor roto o ajustes ilegibles vuelven a voz', () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ companionReply: 'telepatía' }));
    expect(readCompanionReply()).toBe('voice');
    localStorage.setItem(SETTINGS_STORAGE_KEY, '{no es json');
    expect(readCompanionReply()).toBe('voice');
  });
});

// El modal de sacar a Daimon promete cosas de la pantallita ("sólo mira tu pantalla cuando
// le señalás algo", voz o escrito, el permiso del sistema). En el navegador y en Android
// no hay pantallita: ahí salía igual, y nada de lo que decía era cierto.
describe("companionToggle: qué hace el ítem «Daimon acompañante»", () => {
  it("con Daimon afuera, lo guarda", () => {
    expect(companionToggle({ out: true, hasScreenWindow: true })).toBe("put-away");
    expect(companionToggle({ out: true, hasScreenWindow: false })).toBe("put-away");
  });

  it("en el escritorio, antes de sacarlo pregunta", () => {
    expect(companionToggle({ out: false, hasScreenWindow: true })).toBe("ask");
  });

  it("donde no hay pantallita lo saca directo, sin el modal", () => {
    expect(companionToggle({ out: false, hasScreenWindow: false })).toBe("take-out");
  });
});

describe('COMPANION_REPLY_OPTIONS', () => {
  it('ofrece las dos maneras de contestar, con la voz primero', () => {
    expect(COMPANION_REPLY_OPTIONS).toEqual([
      { value: 'voice', label: 'Por voz' },
      { value: 'text', label: 'Por escrito' },
    ]);
    expect(COMPANION_REPLY_OPTIONS.every((option) => isCompanionReply(option.value))).toBe(true);
  });
});
