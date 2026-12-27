// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { modelChoiceWireFields, modelRefFor, teamChoiceFor } from './agentModels';
import { DEFAULT_AGENT_TEAM_PREFS } from './agentTeamPrefs';
import type { ProviderConnection } from './providerConnectionsApi';

function connection(overrides: Partial<ProviderConnection> & { id: string }): ProviderConnection {
  return {
    provider: 'openai',
    label: overrides.id,
    base_url: 'https://example.invalid/v1',
    default_model: 'default-model',
    protocol: 'openai_compatible',
    source: 'user',
    active: false,
    api_key_configured: true,
    status: 'available',
    model_count: 1,
    tags: {},
    ...overrides,
  };
}

describe('modelRefFor', () => {
  it('en modo local el equipo usa el modelo de la máquina, aunque haya conexiones y un modelo cloud elegido', () => {
    expect(
      modelRefFor({
        mode: 'local',
        canUseRemoteModels: false,
        cloudModelId: 'glm-5.2',
        connections: [connection({ id: 'conn-1', default_model: 'glm-5.2', active: true })],
      }),
    ).toEqual({
      writerAgent: 'native-coder',
      modelRef: 'local',
    });
  });

  it('en nube sin modelo elegido usa la conexión activa del host', () => {
    expect(modelRefFor({ mode: 'cloud', canUseRemoteModels: true })).toEqual({
      writerAgent: 'native-coder',
      modelRef: 'cloud',
    });
  });

  // El selector puede decir "nube" mientras el host todavía no tiene proveedor
  // listo. Mandar `cloud` haría fallar la ejecución con un error del host.
  it('sin proveedor listo cae a local aunque el modo diga nube', () => {
    expect(modelRefFor({ mode: 'cloud', canUseRemoteModels: false }).modelRef).toBe('local');
  });

  it('sin conexiones no se rompe lo que ya andaba: cae a cloud aunque haya un modelo elegido', () => {
    expect(
      modelRefFor({
        mode: 'cloud',
        canUseRemoteModels: true,
        cloudModelId: 'glm-5.2',
        connections: [],
      }).modelRef,
    ).toBe('cloud');
  });

  it('si una conexión tiene ese modelo como default, la referencia es esa conexión sin barra', () => {
    const result = modelRefFor({
      mode: 'cloud',
      canUseRemoteModels: true,
      cloudModelId: 'glm-5.2',
      connections: [
        connection({ id: 'conn-glm', default_model: 'glm-5.2', active: false }),
        connection({ id: 'conn-other', default_model: 'deepseek-v3', active: true }),
      ],
    });
    expect(result.modelRef).toBe('connection:conn-glm');
    expect(result.modelRef).not.toContain('/');
  });

  it('si ninguna conexión tiene ese modelo como default, usa la activa con el modelo como override', () => {
    const result = modelRefFor({
      mode: 'cloud',
      canUseRemoteModels: true,
      cloudModelId: 'deepseek-v3',
      connections: [
        connection({ id: 'conn-glm', default_model: 'glm-5.2', active: true }),
        connection({ id: 'conn-other', default_model: 'other-model', active: false }),
      ],
    });
    expect(result.modelRef).toBe('connection:conn-glm/deepseek-v3');
  });

  it('un gratis de otra conexión va a la conexión que lo publica, no a la activa', () => {
    expect(
      modelRefFor({
        mode: 'cloud',
        canUseRemoteModels: true,
        cloudModelId: 'tencent/hy3:free',
        connections: [
          connection({ id: 'conn-deepseek', default_model: 'deepseek-flash', active: true }),
          connection({ id: 'conn-openrouter', default_model: 'openrouter/free', free_models: ['tencent/hy3:free'] }),
        ],
      }),
    ).toEqual({ writerAgent: 'native-coder', modelRef: 'connection:conn-openrouter/tencent/hy3:free' });
  });

  it('un tildado de otra API lo sirve esa API, no la activa (16/12)', () => {
    expect(
      modelRefFor({
        mode: 'cloud',
        canUseRemoteModels: true,
        cloudModelId: 'meta/muse-ember',
        connections: [
          connection({ id: 'conn-deepseek', default_model: 'deepseek-flash', active: true }),
          connection({ id: 'conn-aiml', default_model: 'openai/gpt-6.3-astra', chosen_models: ['meta/muse-ember'] }),
        ],
      }).modelRef,
    ).toBe('connection:conn-aiml/meta/muse-ember');
  });

  it('una conexión sin credencial no se lleva el gratis: sigue la activa', () => {
    expect(
      modelRefFor({
        mode: 'cloud',
        canUseRemoteModels: true,
        cloudModelId: 'tencent/hy3:free',
        connections: [
          connection({ id: 'conn-deepseek', default_model: 'deepseek-flash', active: true }),
          connection({ id: 'conn-or', free_models: ['tencent/hy3:free'], api_key_configured: false }),
        ],
      }).modelRef,
    ).toBe('connection:conn-deepseek/tencent/hy3:free');
  });

  it('sin ninguna conexión activa y sin dueña, cae a cloud', () => {
    const result = modelRefFor({
      mode: 'cloud',
      canUseRemoteModels: true,
      cloudModelId: 'deepseek-v3',
      connections: [connection({ id: 'conn-glm', default_model: 'glm-5.2', active: false })],
    });
    expect(result.modelRef).toBe('cloud');
  });
});

// `teamChoiceFor` es el único lugar que decide si el equipo manda `model_ref`
// (la persona eligió un modelo concreto en el selector del editor, B7) o
// `model_tag` (nadie eligió: cae a la etiqueta por defecto del equipo). Sin
// selector, no hay elección que preservar, así que no hay `model_ref` que
// fabricar — mandar `local` a ciegas sería una segunda fuente de verdad
// compitiendo con la etiqueta.
describe('teamChoiceFor', () => {
  it('sin selector (nadie llamó desde el editor), el equipo pide la etiqueta por defecto', () => {
    expect(teamChoiceFor()).toEqual({ writerAgent: 'native-coder', modelTag: 'peon' });
  });

  it('sin selector, la elección no lleva model_ref: sólo la etiqueta', () => {
    expect(Object.keys(teamChoiceFor())).toEqual(['writerAgent', 'modelTag']);
  });

  it('con selector, delega en modelRefFor tal cual: el modo local sigue siendo local', () => {
    expect(
      teamChoiceFor({ mode: 'local', canUseRemoteModels: false }),
    ).toEqual({ writerAgent: 'native-coder', modelRef: 'local' });
  });

  it('con selector, la elección no lleva model_tag: sólo la referencia que resolvió modelRefFor', () => {
    const result = teamChoiceFor({
      mode: 'cloud',
      canUseRemoteModels: true,
      cloudModelId: 'glm-5.2',
      connections: [connection({ id: 'conn-glm', default_model: 'glm-5.2', active: false })],
    });
    expect(Object.keys(result)).toEqual(['writerAgent', 'modelRef']);
    expect(result).toMatchObject({ modelRef: 'connection:conn-glm' });
  });

  // El escritor y la etiqueta por defecto salen de la pestaña Modelos
  // (prefs persistidas), no de un fijo en código.
  it('el escritor sale de las prefs cuando se pasan explícitas', () => {
    const result = modelRefFor(
      { mode: 'cloud', canUseRemoteModels: true },
      { ...DEFAULT_AGENT_TEAM_PREFS, writerAgent: 'codex' },
    );
    expect(result).toEqual({ writerAgent: 'codex', modelRef: 'cloud' });
  });

  it('sin selector, la etiqueta por defecto sale de las prefs', () => {
    expect(
      teamChoiceFor(undefined, { ...DEFAULT_AGENT_TEAM_PREFS, writerAgent: 'claude-code', defaultTag: 'peon' }),
    ).toEqual({ writerAgent: 'claude-code', modelTag: 'peon' });
  });

  // El Equipo se elige en el selector: si está, viaja `team` y no un
  // `model_ref` que lo contradiga.
  it('con el Equipo elegido en el selector, la corrida pide el Equipo y no un modelo', () => {
    const result = teamChoiceFor({
      mode: 'cloud',
      canUseRemoteModels: true,
      cloudModelId: 'glm-5.2',
      connections: [connection({ id: 'conn-glm', default_model: 'glm-5.2', active: true })],
      team: true,
    });
    expect(result).toEqual({ writerAgent: 'native-coder', team: true });
  });

  it('el Equipo vale aunque el selector esté en local y sin nube', () => {
    expect(
      teamChoiceFor(
        { mode: 'local', canUseRemoteModels: false, team: true },
        { ...DEFAULT_AGENT_TEAM_PREFS, writerAgent: 'codex' },
      ),
    ).toEqual({ writerAgent: 'codex', team: true });
  });

  it('sin el Equipo, el selector sigue mandando el modelo concreto', () => {
    expect(
      teamChoiceFor({ mode: 'local', canUseRemoteModels: false, team: false }),
    ).toEqual({ writerAgent: 'native-coder', modelRef: 'local' });
  });

  it('sin selector, el Equipo guardado manda sobre la etiqueta por defecto (Work del chat)', () => {
    expect(teamChoiceFor(undefined, DEFAULT_AGENT_TEAM_PREFS, true)).toEqual({
      writerAgent: 'native-coder',
      team: true,
    });
    expect(teamChoiceFor(undefined, DEFAULT_AGENT_TEAM_PREFS, false)).toEqual({
      writerAgent: 'native-coder',
      modelTag: 'peon',
    });
  });

  it('con selector, el escritor de las prefs viaja también en la referencia', () => {
    const result = teamChoiceFor(
      { mode: 'local', canUseRemoteModels: false },
      { ...DEFAULT_AGENT_TEAM_PREFS, writerAgent: 'opencode-qwen' },
    );
    expect(result).toEqual({ writerAgent: 'opencode-qwen', modelRef: 'local' });
  });
});

describe('modelChoiceWireFields', () => {
  it('traduce cada elección a una sola clave del body', () => {
    expect(modelChoiceWireFields({ writerAgent: 'native-coder', team: true })).toEqual({ team: true });
    expect(modelChoiceWireFields({ writerAgent: 'native-coder', modelRef: 'local' })).toEqual({ model_ref: 'local' });
    expect(modelChoiceWireFields({ writerAgent: 'native-coder', modelTag: 'arquitecto' })).toEqual({
      model_tag: 'arquitecto',
    });
  });
});

// 29/11: Claude Code elegido en el desplegable escribe él, diga lo que diga el Peón de Ajustes.
describe('teamChoiceFor con un programa elegido', () => {
  it('viaja como escritor, con el modelo del selector como única fuente de modelo', () => {
    const choice = teamChoiceFor({ mode: 'local', canUseRemoteModels: false, program: 'claude-code' }, DEFAULT_AGENT_TEAM_PREFS);
    expect(choice).toEqual({ writerAgent: 'claude-code', modelRef: 'local' });
    expect(modelChoiceWireFields(choice)).toEqual({ model_ref: 'local' });
  });

  it('manda sobre el Equipo si quedaron los dos guardados', () => {
    const choice = teamChoiceFor(
      { mode: 'local', canUseRemoteModels: false, program: 'claude-code', team: true },
      DEFAULT_AGENT_TEAM_PREFS,
    );
    expect(choice).toEqual({ writerAgent: 'claude-code', modelRef: 'local' });
  });

  it('con un modelo del programa elegido, viaja ese modelo junto al escritor', () => {
    const choice = teamChoiceFor({ mode: 'local', canUseRemoteModels: false, program: 'claude-code:opus' }, DEFAULT_AGENT_TEAM_PREFS);
    expect(choice).toEqual({ writerAgent: 'claude-code', writerModel: 'opus', modelRef: 'local' });
  });

  // 30/11: el selector de esfuerzo del Editor guardaba la elección y el pedido no la llevaba.
  it('el esfuerzo elegido para un modelo de nube viaja con el pedido; en local o con el Equipo, no', () => {
    localStorage.setItem('daimon.modelEffort', JSON.stringify({ 'deepseek-flash': 'high' }));
    const cloud = { mode: 'cloud', canUseRemoteModels: true, cloudModelId: 'deepseek-flash' } as const;

    const choice = teamChoiceFor(cloud, DEFAULT_AGENT_TEAM_PREFS);
    expect(choice).toMatchObject({ reasoningVariant: 'high' });
    expect(teamChoiceFor({ ...cloud, mode: 'local' }, DEFAULT_AGENT_TEAM_PREFS)).not.toHaveProperty('reasoningVariant');
    expect(teamChoiceFor({ ...cloud, team: true }, DEFAULT_AGENT_TEAM_PREFS)).not.toHaveProperty('reasoningVariant');
    localStorage.clear();
  });

  it('una elección guardada que no es un programa no cambia quién escribe', () => {
    const choice = teamChoiceFor({ mode: 'local', canUseRemoteModels: false, program: 'claude-code:--x y' }, DEFAULT_AGENT_TEAM_PREFS);
    expect(choice).toEqual({ writerAgent: 'native-coder', modelRef: 'local' });
  });

  it('sin programa, todo sigue como antes', () => {
    expect(teamChoiceFor({ mode: 'local', canUseRemoteModels: false, program: null }, DEFAULT_AGENT_TEAM_PREFS)).toEqual({
      writerAgent: 'native-coder',
      modelRef: 'local',
    });
  });
});
