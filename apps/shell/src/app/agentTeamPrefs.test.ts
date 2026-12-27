import { describe, expect, it, vi, afterEach } from 'vitest';

import {
  DEFAULT_AGENT_TEAM_PREFS,
  clampAgentTeamPrefs,
  loadAgentTeamPrefs,
  saveAgentTeamPrefs,
} from './agentTeamPrefs';

function stubStorage(entries: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(entries));
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  });
  return store;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('agentTeamPrefs', () => {
  it('por defecto escribe el nativo con el Peón y los límites del host', () => {
    expect(DEFAULT_AGENT_TEAM_PREFS).toEqual({
      writerAgent: 'native-coder',
      qwenReview: false,
      defaultTag: 'peon',
      maxSteps: 24,
      maxTokens: 4096,
      timeoutSeconds: 1200,
    });
  });

  // El modo de cada puesto se mudó al host (2/10): un blob viejo que lo traiga
  // se lee sin él, y no vuelve a guardarse.
  it('ignora el modo de los puestos que guardaban los navegadores viejos', () => {
    const prefs = clampAgentTeamPrefs({ writerAgent: 'codex', slotModes: { arquitecto: 'manual', peon: 'default' } });
    expect(prefs.writerAgent).toBe('codex');
    expect('slotModes' in prefs).toBe(false);
  });

  it('sin nada guardado devuelve los defaults', () => {
    stubStorage();
    expect(loadAgentTeamPrefs()).toEqual(DEFAULT_AGENT_TEAM_PREFS);
  });

  it('hace round-trip por localStorage bajo la clave daimon.agentTeam', () => {
    const store = stubStorage();
    saveAgentTeamPrefs({
      ...DEFAULT_AGENT_TEAM_PREFS,
      writerAgent: 'codex',
      qwenReview: true,
      defaultTag: 'arquitecto',
      maxSteps: 10,
      maxTokens: 2048,
      timeoutSeconds: 600,
    });
    expect(store.get('daimon.agentTeam')).toContain('codex');
    expect(loadAgentTeamPrefs()).toMatchObject({
      writerAgent: 'codex',
      qwenReview: true,
      defaultTag: 'arquitecto',
      maxSteps: 10,
      maxTokens: 2048,
      timeoutSeconds: 600,
    });
  });

  it('ante JSON corrupto o storage roto vuelve a los defaults sin tirar', () => {
    stubStorage({ 'daimon.agentTeam': '{not json' });
    expect(loadAgentTeamPrefs()).toEqual(DEFAULT_AGENT_TEAM_PREFS);
  });

  it('clampa los límites a los rangos del host', () => {
    stubStorage({
      'daimon.agentTeam': JSON.stringify({
        maxSteps: 999,
        maxTokens: 1,
        timeoutSeconds: -5,
      }),
    });
    const prefs = loadAgentTeamPrefs();
    expect(prefs.maxSteps).toBe(60);
    expect(prefs.maxTokens).toBe(256);
    expect(prefs.timeoutSeconds).toBe(30);
  });

  it('una etiqueta Sensei guardada (ya no existe) vuelve al Peón', () => {
    stubStorage({ 'daimon.agentTeam': JSON.stringify({ defaultTag: 'sensei' }) });
    expect(loadAgentTeamPrefs().defaultTag).toBe('peon');
  });

  it('descarta escritor y etiqueta inválidos en vez de persistir basura', () => {
    stubStorage({
      'daimon.agentTeam': JSON.stringify({
        writerAgent: 'hal-9000',
        defaultTag: 'jedi',
        qwenReview: 'si',
      }),
    });
    const prefs = loadAgentTeamPrefs();
    expect(prefs.writerAgent).toBe('native-coder');
    expect(prefs.defaultTag).toBe('peon');
    expect(prefs.qwenReview).toBe(false);
  });
});
