import { afterEach, describe, expect, it, vi } from 'vitest';

import { SETTINGS_STORAGE_KEY } from '../identity';
import {
  CHAT_BASE_URL,
  DEFAULT_CHAT_MODEL,
  buildDaimonModelPayload,
  chatRequestBody,
  chatSystemPrompt,
} from './payload';

// Lo usan `chatSystemPrompt` y `chatRequestBody`: los ajustes guardados se simulan acá.
function stubSettings(value: string | null): void {
  vi.stubGlobal('localStorage', { getItem: (_k: string) => value, setItem: () => undefined });
}

describe('buildDaimonModelPayload', () => {
  it('sin selección arma un turno local con el modelo por defecto', () => {
    expect(buildDaimonModelPayload()).toEqual({
      model: DEFAULT_CHAT_MODEL,
      local_model: DEFAULT_CHAT_MODEL,
      cloud_model: undefined,
      routing_mode: 'local',
    });
  });

  it('un string es el atajo "local con este modelo"', () => {
    expect(buildDaimonModelPayload('  daimon-x  ')).toEqual({
      model: 'daimon-x',
      local_model: 'daimon-x',
      routing_mode: 'local',
    });
  });

  it('un string vacío o en blanco no manda "" al host', () => {
    expect(buildDaimonModelPayload('   ').model).toBe(DEFAULT_CHAT_MODEL);
    expect(buildDaimonModelPayload('').model).toBe(DEFAULT_CHAT_MODEL);
  });

  it('un localModel en blanco tampoco: el host nunca recibe local_model vacío', () => {
    const payload = buildDaimonModelPayload({ mode: 'local', model: '', localModel: '   ' });

    expect(payload.local_model).toBe(DEFAULT_CHAT_MODEL);
    expect(payload.model).toBe(DEFAULT_CHAT_MODEL);
  });

  it('en nube el `model` efectivo es el de la nube; en local, el local', () => {
    expect(buildDaimonModelPayload({ mode: 'cloud', model: '', cloudModel: 'deepseek-v4-pro' })).toMatchObject({
      model: 'deepseek-v4-pro',
      cloud_model: 'deepseek-v4-pro',
      routing_mode: 'cloud',
    });
    expect(
      buildDaimonModelPayload({ mode: 'local', model: '', localModel: 'qwen3-vl-30b', cloudModel: 'deepseek-v4-pro' }),
    ).toMatchObject({ model: 'qwen3-vl-30b', routing_mode: 'local' });
  });

  it('un `model` explícito le gana al modo', () => {
    expect(
      buildDaimonModelPayload({ mode: 'cloud', model: 'elegido-a-mano', cloudModel: 'deepseek-v4-pro' }).model,
    ).toBe('elegido-a-mano');
  });

  it('si falta el modelo de nube cae al local en vez de mandar undefined', () => {
    const payload = buildDaimonModelPayload({ mode: 'cloud', model: '  ', localModel: 'qwen3-vl-30b' });

    expect(payload.model).toBe('qwen3-vl-30b');
    expect(payload.cloud_model).toBeUndefined();
  });

  it('recorta los espacios de cada modelo elegido en la UI', () => {
    expect(
      buildDaimonModelPayload({ mode: 'cloud', model: ' ', localModel: ' qwen3-vl-30b ', cloudModel: ' deepseek-v4-pro ' }),
    ).toMatchObject({ model: 'deepseek-v4-pro', local_model: 'qwen3-vl-30b', cloud_model: 'deepseek-v4-pro' });
  });

  it('no manda sensei_mode: el modo Sensei se retiró el 27/9/2026', () => {
    expect(buildDaimonModelPayload({ mode: 'local', model: 'x' })).not.toHaveProperty('sensei_mode');
    expect(buildDaimonModelPayload('x')).not.toHaveProperty('sensei_mode');
  });
});

describe('CHAT_BASE_URL', () => {
  it('apunta a la puerta /v1 del host, no a la raíz de un servicio', () => {
    // El chat entra por host-rs: pegarle directo a llama-server saltearía la
    // inyección de esporas (por eso la URL termina en /v1 del host, no :8000).
    expect(CHAT_BASE_URL).toMatch(/\/v1$/);
    expect(`${CHAT_BASE_URL}/chat/completions`).toMatch(/\/v1\/chat\/completions$/);
  });
});

describe('chatSystemPrompt', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('se rearma en cada turno con la identidad guardada en Settings', () => {
    stubSettings(null);
    expect(chatSystemPrompt()).not.toContain('Aurora');

    stubSettings(JSON.stringify({ daimonName: 'Aurora', daimonPersonality: 'seca y directa' }));

    const prompt = chatSystemPrompt();
    expect(prompt).toContain('Aurora');
    expect(prompt).toContain('seca y directa');
    // La clave es la misma que usa Settings: si divergen, renombrar al daimon
    // deja de tener efecto en el próximo turno.
    expect(SETTINGS_STORAGE_KEY).toBe('daimon_settings');
  });

  it('el chat lleva lo abierto de la ficha y nada de lo que tiene candado', () => {
    stubSettings(
      JSON.stringify({
        profile: {
          entries: {
            work: { text: 'Sonidista', locked: false },
            help: { text: 'Ordenar mi semana', locked: true },
          },
        },
      }),
    );

    const prompt = chatSystemPrompt();

    expect(prompt).toContain('Se dedica a: Sonidista');
    expect(prompt).not.toContain('Ordenar mi semana');
  });
});

describe('chatRequestBody', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const input = {
    model: 'm',
    localModel: 'l',
    cloudModel: 'c',
    routingMode: 'cloud' as const,
    reasoningVariant: null,
    messages: [
      { role: 'system' as const, content: 's' },
      { role: 'assistant' as const, content: 'Criás alpacas.', private: true },
    ],
  };

  it('lleva el historial tal cual, con la marca de lo privado, para que decida el host', () => {
    const body = chatRequestBody(input);
    expect(body).toMatchObject({
      model: 'm',
      local_model: 'l',
      cloud_model: 'c',
      routing_mode: 'cloud',
      stream: true,
      temperature: 0.4,
      max_tokens: 2048,
    });
    expect((body.messages as { private?: boolean }[])[1]!.private).toBe(true);
    expect('reasoning_variant' in body).toBe(false);
    expect('private_context' in body).toBe(false);
  });

  it('lo que tiene candado va en un campo aparte, nunca dentro de los mensajes', () => {
    stubSettings(JSON.stringify({ profile: { entries: { help: { text: 'Ordenar mi semana', locked: true } } } }));

    const body = chatRequestBody({ ...input, reasoningVariant: 'high' });

    expect(body.private_context).toContain('Quiere ayuda con: Ordenar mi semana');
    expect(JSON.stringify(body.messages)).not.toContain('Ordenar mi semana');
    expect(body.reasoning_variant).toBe('high');
  });
});

// «debo poder usar los modelos en todas partes, los de suscripción también en el chat».
describe('chatRequestBody con un programa de suscripción', () => {
  afterEach(() => vi.unstubAllGlobals());
  const base = { model: 'm', cloudModel: 'deepseek-flash', routingMode: 'local' as const, reasoningVariant: null, messages: [] };

  it('con Claude Code elegido, contesta él: va como modelo de la nube y en nube', () => {
    stubSettings(null);
    const body = chatRequestBody({ ...base, program: 'claude-code:opus' });
    expect(body.cloud_model).toBe('program:claude-code:opus');
    expect(body.routing_mode).toBe('cloud');
  });

  it('sin programa, el pedido es el de siempre', () => {
    stubSettings(null);
    const body = chatRequestBody({ ...base, program: null });
    expect(body.cloud_model).toBe('deepseek-flash');
    expect(body.routing_mode).toBe('local');
  });
});
