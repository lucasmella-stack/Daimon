// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import type { ModelTagAssignments } from './modelTagsApi';
import type { ProviderConnection } from './providerConnectionsApi';
import { readTeamSelected, saveTeamSelected, TEAM_STORAGE_KEY, teamOption } from './teamChoice';

const DS = { id: 'pc_ds', label: 'DeepSeek', default_model: 'deepseek-v4-pro' } as ProviderConnection;

const BOTH: ModelTagAssignments = {
  arquitecto: { target: 'pc_ds', model: 'deepseek-v4-pro', model_ref: 'connection:pc_ds/deepseek-v4-pro' },
  peon: { target: 'local', model: null, model_ref: 'local' },
};

afterEach(() => localStorage.clear());

describe('teamOption', () => {
  it('con los dos puestos asignados dice qué modelo es cada uno', () => {
    expect(teamOption(BOTH, [DS])).toEqual({
      detail: 'deepseek-v4-pro → local',
      reason: null,
    });
  });

  it('puede ser todo en la nube', () => {
    const cloud: ModelTagAssignments = {
      ...BOTH,
      peon: { target: 'pc_ds', model: 'deepseek-flash', model_ref: 'connection:pc_ds/deepseek-flash' },
    };
    expect(teamOption(cloud, [DS]).detail).toBe('deepseek-v4-pro → deepseek-flash');
  });

  it.each([
    [{ ...BOTH, peon: null }, 'Peón sin modelo'],
    [{ ...BOTH, arquitecto: null }, 'Arquitecto sin modelo'],
    [{ arquitecto: null, peon: null }, 'Arquitecto y Peón sin modelo'],
  ] as const)('sin modelo para un puesto no se puede elegir y dice cuál', (assignments, reason) => {
    const option = teamOption(assignments, [DS]);
    expect(option.detail).toBeNull();
    expect(option.reason).toContain(reason);
  });

  it('sin respuesta del host lo dice, no lo esconde', () => {
    expect(teamOption(null, [], 'HTTP 500').reason).toContain('HTTP 500');
    expect(teamOption(null).reason).toBe('Leyendo las etiquetas…');
  });
});

describe('la elección guardada', () => {
  it('se guarda y se lee; lo que no es booleano cuenta como no elegido', () => {
    expect(readTeamSelected()).toBe(false);
    saveTeamSelected(true);
    expect(readTeamSelected()).toBe(true);
    localStorage.setItem(TEAM_STORAGE_KEY, JSON.stringify('arquitecto'));
    expect(readTeamSelected()).toBe(false);
  });
});
