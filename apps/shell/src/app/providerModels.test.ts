import { describe, expect, it } from 'vitest';

import type { ChatModelOption } from './models';
import { withProviderModels } from './providerModels';

const cloud = (id: string, requiredKey: ChatModelOption['requiredKey'], label = id): ChatModelOption => ({
  id, label, provider: 'cloud', brand: 'deepseek', locked: true, description: '', requiredKey,
});
const catalog: ChatModelOption[] = [
  { id: 'qwen3-vl-30b', label: 'Qwen', provider: 'local', brand: 'qwen', locked: false, description: '' },
  cloud('deepseek-v4-pro', 'deepseek', 'DeepSeek V4 Pro'),
  cloud('deepseek-v4-flash', 'deepseek'),
  cloud('deepseek-chat', 'deepseek'),
  cloud('glm-5.2', 'zhipu'),
];

describe('withProviderModels', () => {
  it('muestra el nombre real que publica el proveedor, también sobre el de la tabla', () => {
    const merged = withProviderModels(
      catalog,
      {
        provider: 'deepseek',
        models: ['deepseek-flash', 'deepseek-v4-pro'],
        source: 'provider',
        names: { 'deepseek-flash': 'DeepSeek V4.1 Flash 1017', 'deepseek-v4-pro': 'DeepSeek V4 Pro 0813' },
      },
      'deepseek',
      'deepseek',
    );
    const deepseek = merged.filter((m) => m.requiredKey === 'deepseek');

    expect(deepseek.map((m) => m.label)).toEqual(['DeepSeek V4.1 Flash 1017', 'DeepSeek V4 Pro 0813']);
  });

  it('del proveedor quedan los que su API lista, en su orden; los viejos se van y los nuevos aparecen', () => {
    const merged = withProviderModels(
      catalog,
      { provider: 'deepseek', models: ['deepseek-flash', 'deepseek-v4-pro'], source: 'provider' },
      'deepseek',
      'deepseek',
    );
    const deepseek = merged.filter((m) => m.requiredKey === 'deepseek');

    expect(deepseek.map((m) => m.id)).toEqual(['deepseek-flash', 'deepseek-v4-pro']);
    expect(deepseek.every((m) => !m.locked)).toBe(true);
    // El que la tabla conocía conserva su nombre lindo.
    expect(deepseek[1]!.label).toBe('DeepSeek V4 Pro');
    // Lo local y lo de otros proveedores no se toca.
    expect(merged.some((m) => m.id === 'qwen3-vl-30b')).toBe(true);
    expect(merged.find((m) => m.id === 'glm-5.2')?.locked).toBe(true);
  });

  it('si el proveedor no contestó, la tabla sigue mandando', () => {
    expect(withProviderModels(catalog, { provider: 'deepseek', models: ['deepseek-v4-pro'], source: 'preset' }, 'deepseek')).toBe(catalog);
    expect(withProviderModels(catalog, null, 'deepseek')).toBe(catalog);
  });

  it('los que el proveedor publica a precio cero quedan marcados como gratis, y van primero', () => {
    const merged = withProviderModels(
      catalog,
      {
        provider: 'openrouter',
        models: ['deepseek/deepseek-flash', 'nvidia/nemotron:free', 'openrouter/free'],
        source: 'provider',
        free: ['nvidia/nemotron:free', 'openrouter/free'],
      },
      'openrouter',
      'openrouter',
    );
    const openrouter = merged.filter((m) => m.requiredKey === 'openrouter');

    expect(openrouter.map((m) => [m.id, m.tier])).toEqual([
      ['nvidia/nemotron:free', 'free'],
      ['openrouter/free', 'free'],
      ['deepseek/deepseek-flash', 'standard'],
    ]);
  });

  it('sin lista de gratis nada cambia de lugar ni de etiqueta', () => {
    const merged = withProviderModels(
      catalog,
      { provider: 'deepseek', models: ['deepseek-flash', 'deepseek-v4-pro'], source: 'provider' },
      'deepseek',
      'deepseek',
    );

    expect(merged.filter((m) => m.requiredKey === 'deepseek').map((m) => m.id)).toEqual(['deepseek-flash', 'deepseek-v4-pro']);
    expect(merged.some((m) => m.requiredKey === 'deepseek' && m.tier === 'free')).toBe(false);
  });

  it('suma los gratis de las otras conexiones, sin llave propia y sin repetir los del proveedor activo', () => {
    const merged = withProviderModels(
      catalog,
      {
        provider: 'deepseek',
        models: ['deepseek-flash'],
        source: 'provider',
        free_elsewhere: [
          { id: 'tencent/hy3:free', provider: 'openrouter', connection_id: 'pc_1' },
          { id: 'deepseek-flash', provider: 'openrouter', connection_id: 'pc_1' },
        ],
      },
      'deepseek',
      'deepseek',
    );

    const free = merged.filter((m) => m.tier === 'free');
    expect(free.map((m) => [m.id, m.brand, m.locked, m.requiredKey])).toEqual([
      ['tencent/hy3:free', 'openrouter', false, undefined],
    ]);
    expect(merged.filter((m) => m.id === 'deepseek-flash')).toHaveLength(1);
  });

  it('los gratis de otras conexiones salen aunque el proveedor activo no haya contestado su lista', () => {
    const merged = withProviderModels(
      catalog,
      {
        provider: 'deepseek',
        models: [],
        source: 'preset',
        free_elsewhere: [{ id: 'tencent/hy3:free', provider: 'openrouter', connection_id: 'pc_1' }],
      },
      'deepseek',
      'deepseek',
    );

    expect(merged.slice(0, catalog.length)).toEqual(catalog);
    expect(merged.at(-1)).toMatchObject({ id: 'tencent/hy3:free', tier: 'free', provider: 'cloud' });
  });

  // 16/12: «agregá muse ember de aimlapi al selector» lo guardaba pero no aparecía, porque la nube
  // activa era DeepSeek. Los tildados de las otras APIs se ofrecen como los gratis, con su API.
  it('suma los tildados de otras APIs, con el nombre de la API y sin pedir otra llave', () => {
    const merged = withProviderModels(
      [],
      {
        provider: 'deepseek',
        models: ['deepseek-flash'],
        source: 'provider',
        chosen_elsewhere: [
          { id: 'meta/muse-ember', provider: 'aimlapi', label: 'aimlapi', connection_id: 'pc_2' },
          { id: 'deepseek-flash', provider: 'aimlapi', label: 'aimlapi', connection_id: 'pc_2' },
        ],
      },
      'deepseek',
      'deepseek',
    );

    const theirs = merged.filter((m) => m.id === 'meta/muse-ember');
    expect(theirs).toHaveLength(1);
    expect(theirs[0]).toMatchObject({ provider: 'cloud', locked: false, description: 'Tildado en aimlapi.' });
    expect(theirs[0]!.requiredKey).toBeUndefined();
    // El que ya ofrece la nube activa no se repite.
    expect(merged.filter((m) => m.id === 'deepseek-flash')).toHaveLength(1);
  });
});
