import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildSystemPrompt,
  DEFAULT_IDENTITY,
  PERSONALITY_PRESETS,
  readIdentity,
  type DaimonIdentity,
} from './identity';

const HESPER: DaimonIdentity = { name: 'Hesper', personality: 'Sobrio y preciso.' };

describe('buildSystemPrompt', () => {
  it('frames the identity in first person ("Me llamo <name>")', () => {
    const prompt = buildSystemPrompt(HESPER, 'chat');
    expect(prompt).toContain('Me llamo Hesper');
    expect(prompt.toLowerCase()).toContain('soy hesper');
    expect(prompt).toContain('Sobrio y preciso.');
  });

  it('never opens with the "Sos <name>" pattern that the model echoes', () => {
    for (const name of ['Daimon', 'Hesper', 'Molty']) {
      const prompt = buildSystemPrompt({ name, personality: 'x' }, 'chat');
      // The declarative "Sos <name>" is the bug; the lowercase quoted directive
      // ("nunca \"sos <name>\"") is intentional and must not trip this guard.
      expect(prompt).not.toContain(`Sos ${name}`);
    }
  });

  it('blank fields fall back to the default identity', () => {
    const prompt = buildSystemPrompt({ name: '   ', personality: '' }, 'chat');
    expect(prompt).toContain(`Me llamo ${DEFAULT_IDENTITY.name}`);
    expect(prompt).toContain(DEFAULT_IDENTITY.personality);
  });

  it('varies the style per surface but keeps the same identity frame', () => {
    const chat = buildSystemPrompt(HESPER, 'chat');
    const proactive = buildSystemPrompt(HESPER, 'proactive');
    expect(chat).toContain('Me llamo Hesper');
    expect(proactive).toContain('Me llamo Hesper');
    expect(chat).not.toEqual(proactive);
    expect(proactive).toContain('1 o 2 oraciones');
  });

  it('includes self-knowledge so the model does not deny its own capabilities', () => {
    const prompt = buildSystemPrompt(HESPER, 'chat');
    expect(prompt).toContain('memoria persistente');
    expect(prompt).toContain('aprendo con el uso');
    // 5/11: ni el almacén de correcciones entrena nada ni la nube entra sola.
    expect(prompt).not.toMatch(/entrenan mis modelos|escalo a un modelo/);
    expect(prompt).toContain('agentes');
    expect(prompt).toContain('No soy estático');
    // The same frame reaches every surface, not just chat.
    expect(buildSystemPrompt(HESPER, 'voice')).toContain('memoria persistente');
  });

  it('lo que sabe de la persona va entre la identidad y el estilo', () => {
    const about = 'Lo que sé de la persona con la que trabajo:\n- Se dedica a: Sonidista';
    const prompt = buildSystemPrompt(HESPER, 'voice', about);

    expect(prompt.indexOf('Me llamo Hesper')).toBeLessThan(prompt.indexOf('Se dedica a: Sonidista'));
    expect(prompt.indexOf('Se dedica a: Sonidista')).toBeLessThan(prompt.indexOf('apto para ser hablado'));
  });

  // Review Focus 2.
  it('sin nada de la persona, el prompt es exactamente el de siempre', () => {
    const plain = buildSystemPrompt(HESPER, 'voice');

    // La unión de siempre: la identidad, un espacio y el estilo. Sin saltos de línea.
    expect(plain).toContain(
      'Si no sé algo, lo admito con honestidad en vez de inventar. Respondé en español, directo y natural, apto para ser hablado.',
    );
    expect(plain).not.toContain('\n');
    expect(buildSystemPrompt(HESPER, 'voice', '')).toBe(plain);
    expect(buildSystemPrompt(HESPER, 'voice', '  \n ')).toBe(plain);
  });

  it('exposes selectable personality presets including the default', () => {
    expect(PERSONALITY_PRESETS.length).toBeGreaterThanOrEqual(2);
    expect(PERSONALITY_PRESETS.some((p) => p.personality === DEFAULT_IDENTITY.personality)).toBe(
      true,
    );
  });
});

describe('readIdentity', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubStorage(value: string | null): void {
    vi.stubGlobal('localStorage', {
      getItem: (_k: string) => value,
      setItem: () => undefined,
    });
  }

  it('returns the persisted name and personality', () => {
    stubStorage(JSON.stringify({ daimonName: 'Hesper', daimonPersonality: 'Sobrio.' }));
    expect(readIdentity()).toEqual({ name: 'Hesper', personality: 'Sobrio.' });
  });

  it('fills missing or blank fields with the defaults', () => {
    stubStorage(JSON.stringify({ daimonName: '  ' }));
    expect(readIdentity()).toEqual(DEFAULT_IDENTITY);
  });

  it('returns the default identity when nothing is stored', () => {
    stubStorage(null);
    expect(readIdentity()).toEqual(DEFAULT_IDENTITY);
  });

  it('returns the default identity on malformed JSON', () => {
    stubStorage('{ not json');
    expect(readIdentity()).toEqual(DEFAULT_IDENTITY);
  });

  // Medido el 22/12/2026 con el modelo local: sin esto, «Escribí un cuento» volvía «contame qué escribiste» en 6 de 16.
  it('en el chat, «escribí» o «elegí» al empezar es un pedido, no algo que la persona ya hizo', () => {
    const chat = buildSystemPrompt(HESPER, 'chat');
    expect(chat).toMatch(/empieza con «escribí».*es una orden/);
    expect(chat).toContain('«ayer escribí…»');
  });

  // La ayuda de Daimon (30/9): explica la app a partir de lo que la persona señala.
  // Sin el mapa de la app el modelo inventa secciones que no existen.
  it('la ayuda lleva el mapa de la app y pide una explicación corta sin markdown', () => {
    const help = buildSystemPrompt(HESPER, 'help');
    expect(help).toContain('Cerebro');
    expect(help).toContain('Kernel');
    expect(help).toContain('pantallita');
    expect(help).toMatch(/sin markdown/i);
  });
});
