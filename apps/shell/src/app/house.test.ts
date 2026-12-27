import { describe, expect, it } from 'vitest';

import { countOn, createDevice, groupByRoom, toggleDevice } from './house';

const NOW = 1_750_000_000_000;

describe('createDevice', () => {
  it('trims fields and defaults the room', () => {
    const device = createDevice('  Velador ', '  Pieza ', 'luz', NOW);
    expect(device).toMatchObject({ name: 'Velador', room: 'Pieza', type: 'luz', on: false });

    expect(createDevice('Enchufe', '   ', 'enchufe', NOW).room).toBe('Sin ambiente');
  });
});

describe('toggleDevice', () => {
  it('flips only the target device', () => {
    const a = createDevice('Luz living', 'Living', 'luz', NOW);
    const b = createDevice('Enchufe pava', 'Cocina', 'enchufe', NOW);

    const next = toggleDevice([a, b], b.id);
    expect(next.find((d) => d.id === a.id)?.on).toBe(false);
    expect(next.find((d) => d.id === b.id)?.on).toBe(true);
  });
});

describe('groupByRoom + countOn', () => {
  it('groups by room alphabetically and counts the on devices', () => {
    const a = createDevice('Luz', 'Living', 'luz', NOW);
    const b = createDevice('Pava', 'Cocina', 'enchufe', NOW);
    const c = { ...createDevice('Parlante', 'Living', 'parlante', NOW), on: true };

    const groups = groupByRoom([a, b, c]);
    expect(groups.map(([room]) => room)).toEqual(['Cocina', 'Living']);
    expect(groups[1]![1]).toHaveLength(2);
    expect(countOn([a, b, c])).toBe(1);
  });
});
