import { describe, expect, it } from 'vitest';

import {
  DEFAULT_LOCAL_MODEL_ID,
  DEFAULT_ZAI_MODEL_ID,
  availableModels,
  catalogWithKeys,
  localCatalogEntries,
  lockedModelCount,
  modelLabel,
  resolveProviderModel,
  resolveSelectableModel,
  servedLocalModel,
  silentLocalModel,
} from './models';
import type { ApiKeyConfig } from './models';

const NO_KEYS: ApiKeyConfig = {};
const WITH_ANTHROPIC: ApiKeyConfig = { anthropic: 'sk-ant-test123' };
const WITH_XIAOMI: ApiKeyConfig = { xiaomi: 'tp-example-token-1234567890' };
const WITH_ZAI: ApiKeyConfig = { zhipu: 'zai-example-token-1234567890' };
const WITH_GENERIC_OPENAI_KEY: ApiKeyConfig = { openai: 'sk-abcdefghijklmnopqrstuvwxyz123456' };
const WITH_OPENAI_PROJECT_KEY: ApiKeyConfig = { openai: 'sk-proj-example-token-1234567890' };

describe('catalogWithKeys', () => {
  it('keeps the catalog untouched when the default already exists', () => {
    const catalog = catalogWithKeys(DEFAULT_LOCAL_MODEL_ID, NO_KEYS);
    expect(catalog.filter((m) => m.id === DEFAULT_LOCAL_MODEL_ID)).toHaveLength(1);
    // qwen3-vl-30b es el que sirve llama-server (primero en MODEL_CATALOG); que el
    // default ya exista NO debe prepender un duplicado, así que el catálogo queda
    // intacto con el modelo de producción a la cabeza.
    expect(catalog[0]).toMatchObject({ id: DEFAULT_LOCAL_MODEL_ID, provider: 'local' });
  });

  it('prepends an unlocked local entry for an unknown env default', () => {
    const catalog = catalogWithKeys('custom-finetune', NO_KEYS);
    expect(catalog[0]).toMatchObject({ id: 'custom-finetune', provider: 'local', locked: false });
  });

  it('locks cloud models when no API keys are set', () => {
    const catalog = catalogWithKeys(DEFAULT_LOCAL_MODEL_ID, NO_KEYS);
    const cloudModels = catalog.filter((m) => m.provider === 'cloud');
    expect(cloudModels.every((m) => m.locked)).toBe(true);
  });

  it('unlocks anthropic models when anthropic key is set', () => {
    const catalog = catalogWithKeys(DEFAULT_LOCAL_MODEL_ID, WITH_ANTHROPIC);
    const anthropicModels = catalog.filter((m) => m.brand === 'anthropic');
    expect(anthropicModels.every((m) => !m.locked)).toBe(true);
    // Other cloud models should still be locked
    const openaiModels = catalog.filter((m) => m.brand === 'openai');
    expect(openaiModels.every((m) => m.locked)).toBe(true);
  });

  it('unlocks Xiaomi MiMo models when xiaomi key is set', () => {
    const catalog = catalogWithKeys(DEFAULT_LOCAL_MODEL_ID, WITH_XIAOMI);
    expect(catalog.find((m) => m.id === 'mimo-v2.5-pro')).toMatchObject({ locked: false });
    expect(catalog.find((m) => m.id === 'gpt-4o')).toMatchObject({ locked: true });
  });

  it('unlocks the full Z.ai GLM catalog when zhipu key is set', () => {
    const catalog = catalogWithKeys(DEFAULT_LOCAL_MODEL_ID, WITH_ZAI);
    const zaiModels = catalog.filter((m) => m.brand === 'zhipu');

    expect(zaiModels.length).toBeGreaterThan(2);
    expect(catalog.find((m) => m.id === DEFAULT_ZAI_MODEL_ID)).toMatchObject({ locked: false });
    expect(catalog.find((m) => m.id === 'glm-4.7')).toMatchObject({ locked: false });
    expect(catalog.find((m) => m.id === 'gpt-4o')).toMatchObject({ locked: true });
  });

  it('does not unlock OpenAI models from an ambiguous generic sk key', () => {
    const catalog = catalogWithKeys(DEFAULT_LOCAL_MODEL_ID, WITH_GENERIC_OPENAI_KEY);
    expect(catalog.find((m) => m.id === 'gpt-4o')).toMatchObject({ locked: true });
  });

  it('unlocks OpenAI models from an OpenAI-specific project key', () => {
    const catalog = catalogWithKeys(DEFAULT_LOCAL_MODEL_ID, WITH_OPENAI_PROJECT_KEY);
    expect(catalog.find((m) => m.id === 'gpt-4o')).toMatchObject({ locked: false });
  });

  it('returns only usable models for the dropdown', () => {
    const catalog = catalogWithKeys(DEFAULT_LOCAL_MODEL_ID, NO_KEYS);
    const available = availableModels(catalog);
    expect(available.every((m) => !m.locked)).toBe(true);
    expect(available.map((m) => m.provider).every((p) => p === 'local')).toBe(true);
    expect(lockedModelCount(catalog)).toBeGreaterThan(0);
  });
});

describe('resolveSelectableModel', () => {
  it('returns the stored id when it exists and is unlocked', () => {
    const catalog = catalogWithKeys(DEFAULT_LOCAL_MODEL_ID, WITH_XIAOMI);
    expect(resolveSelectableModel(catalog, 'mimo-v2.5-pro', DEFAULT_LOCAL_MODEL_ID)).toBe('mimo-v2.5-pro');
  });

  it('falls back when the stored id is locked, archived or unknown', () => {
    const catalog = catalogWithKeys(DEFAULT_LOCAL_MODEL_ID, NO_KEYS);
    expect(resolveSelectableModel(catalog, 'daimon-cloud', DEFAULT_LOCAL_MODEL_ID)).toBe(DEFAULT_LOCAL_MODEL_ID);
    // Los fine-tunes archivados en HF ya no están en el catálogo: caen al local.
    expect(resolveSelectableModel(catalog, 'daimon-r', DEFAULT_LOCAL_MODEL_ID)).toBe(DEFAULT_LOCAL_MODEL_ID);
    expect(resolveSelectableModel(catalog, 'ghost-model', DEFAULT_LOCAL_MODEL_ID)).toBe(DEFAULT_LOCAL_MODEL_ID);
    expect(resolveSelectableModel(catalog, undefined, DEFAULT_LOCAL_MODEL_ID)).toBe(DEFAULT_LOCAL_MODEL_ID);
  });
});

describe('resolveProviderModel', () => {
  it('keeps local and cloud selections independent', () => {
    const catalog = catalogWithKeys(DEFAULT_LOCAL_MODEL_ID, WITH_XIAOMI);
    expect(resolveProviderModel(catalog, 'mimo-v2.5-pro', DEFAULT_LOCAL_MODEL_ID, 'local')).toBe(
      DEFAULT_LOCAL_MODEL_ID,
    );
    expect(resolveProviderModel(catalog, DEFAULT_LOCAL_MODEL_ID, 'mimo-v2.5-pro', 'cloud')).toBe(
      'mimo-v2.5-pro',
    );
  });

  it('the only local model is the served one; until the host says which, it is just «Modelo local»', () => {
    const catalog = catalogWithKeys(DEFAULT_LOCAL_MODEL_ID, NO_KEYS);
    const locals = catalog.filter((m) => m.provider === 'local');
    expect(locals.map((m) => m.id)).toEqual([DEFAULT_LOCAL_MODEL_ID]);
    expect(locals[0]?.label).toBe('Modelo local');
  });
});

describe('modelLabel', () => {
  it('resolves the label and falls back to the raw id', () => {
    const catalog = catalogWithKeys(DEFAULT_LOCAL_MODEL_ID, NO_KEYS);
    expect(modelLabel(catalog, DEFAULT_LOCAL_MODEL_ID)).toBe('Modelo local');
    expect(modelLabel(catalog, 'unknown')).toBe('unknown');
  });
});

describe('localCatalogEntries · quién programa (16/11, hallazgo #17)', () => {
  const gemma = {
    id: 'gemma4-e4b',
    label: 'gemma4-e4b',
    provider: 'llama-server' as const,
    active: true,
    loaded: true,
    vision: true,
    context: 16384,
    size_bytes: null,
    size_vram_bytes: null,
    family: null,
  };

  it('con un modelo de código aparte, el nombre dice los dos y la descripción quién hace qué', () => {
    const [entry] = localCatalogEntries([gemma], null, 'mellum2.1');
    expect(entry?.label).toBe('Gemma 4 E4B y Mellum 2.1');
    expect(entry?.description).toContain('Mellum 2.1 programa en Work y en el Editor');
    // Proyectos dice «respondió …»: ahí contesta el que charla.
    expect(entry?.chatLabel).toBe('Gemma 4 E4B + Daimon');
  });

  it('sin modelo de código, o si es el mismo que charla, queda como antes', () => {
    expect(localCatalogEntries([gemma], null, null)[0]?.label).toBe('Gemma 4 E4B + Daimon');
    expect(localCatalogEntries([gemma], null, 'gemma4-e4b')[0]?.label).toBe('Gemma 4 E4B + Daimon');
  });

  it('un modelo que no está activo no se nombra con el de código', () => {
    const [entry] = localCatalogEntries([{ ...gemma, active: false }], null, 'mellum2.1');
    expect(entry?.label).toBe('Gemma 4 E4B · llama-server');
  });
});

// 20/11/2026: el modelo local de Daimon (los cuatro juntos) se llama Daimon-O,
// en la app igual que en la web. Antes el desplegable decía «daimon-charla y Mellum 2.1».
describe('Daimon-O · el modelo local con su nombre', () => {
  const nucleo = {
    id: 'daimon-charla',
    label: 'daimon-charla',
    provider: 'llama-server' as const,
    active: true,
    loaded: true,
    vision: true,
    context: 8192,
    size_bytes: null,
    size_vram_bytes: null,
    family: null,
  };

  it('el núcleo con Mellum es Daimon-O, a secas: Mellum es una de sus partes', () => {
    const [entry] = localCatalogEntries([nucleo], null, 'mellum2.1');
    expect(entry?.label).toBe('Daimon-O');
    expect(entry?.chatLabel).toBe('Daimon-O');
    expect(entry?.brand).toBe('daimon');
  });

  const PARTES = [
    { role: 'chat', alias: 'daimon-charla', name: 'Gemma 4 E2B' },
    { role: 'ocr', alias: 'daimon-ocr', name: 'GLM-OCR' },
    { role: 'describe', alias: 'daimon-vista', name: 'Qwen3-VL 2B' },
    { role: 'code', alias: 'mellum2.1', name: 'Mellum 2.1' },
  ];

  it('la descripción dice qué hace cada uno de los cuatro, con los nombres que da el host', () => {
    const [entry] = localCatalogEntries([nucleo], null, 'mellum2.1', PARTES);
    expect(entry?.description).toBe(
      'Gemma 4 E2B conversa, GLM-OCR lee el texto de las capturas y Qwen3-VL 2B describe imágenes; ' +
        'Mellum 2.1 programa en Work y en el Editor. Servido por llama-server; activo.',
    );
  });

  // Estaba escrito a mano: con el núcleo corriendo otro modelo, el selector seguía diciendo Gemma 4 E2B.
  it('si el núcleo corre con otro modelo, la descripción nombra ése', () => {
    const otras = [{ role: 'chat', alias: 'daimon-charla', name: 'Gemma 4 E4B' }, PARTES[1]!];
    const [entry] = localCatalogEntries([nucleo], null, null, otras);
    expect(entry?.description).toContain('Gemma 4 E4B conversa y GLM-OCR lee el texto de las capturas.');
    expect(entry?.description).not.toContain('E2B');
    expect(entry?.description).not.toContain('describe');
  });

  it('si el host no informa las partes, dice qué hace cada una sin nombrar a nadie', () => {
    const [entry] = localCatalogEntries([nucleo], null, 'mellum2.1');
    expect(entry?.description).toContain('Un modelo conversa, otro lee el texto de las capturas y otro describe imágenes');
    expect(entry?.description).toContain('Mellum 2.1 programa en Work y en el Editor');
    expect(entry?.description).not.toContain('Gemma');
    expect(entry?.description).toContain('activo');
  });

  it('un papel que la app no conoce no se nombra', () => {
    const [entry] = localCatalogEntries([nucleo], null, null, [PARTES[0]!, { role: 'traduce', alias: 'x', name: 'Otro' }]);
    expect(entry?.description).toContain('Gemma 4 E2B conversa.');
    expect(entry?.description).not.toContain('Otro');
  });

  it('sin el modelo de código sigue siendo Daimon-O, y no dice que Mellum programa', () => {
    const [entry] = localCatalogEntries([nucleo], null, null);
    expect(entry?.label).toBe('Daimon-O');
    expect(entry?.description).not.toContain('Mellum');
  });

  it('con otro modelo de código, se nombra aparte', () => {
    expect(localCatalogEntries([nucleo], null, 'gemma4-e4b')[0]?.label).toBe('Daimon-O y Gemma 4 E4B');
  });

  it('sin estar activo se nombra igual', () => {
    expect(localCatalogEntries([{ ...nucleo, active: false }], null, 'mellum2.1')[0]?.label).toBe('Daimon-O · llama-server');
  });

  it('quien muestra el alias que sirve el host también dice Daimon-O', () => {
    expect(servedLocalModel('daimon-charla')).toEqual({ name: 'Daimon-O', label: 'Daimon-O', brand: 'daimon' });
    expect(silentLocalModel('daimon-charla').label).toBe('Daimon-O · no responde');
    expect(servedLocalModel('gemma4-e4b').label).toBe('Gemma 4 E4B + Daimon');
  });
});
