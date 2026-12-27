import { describe, expect, it } from 'vitest';

import {
  createTag,
  kindFromText,
  lastSeenLabel,
  presenceFor,
  proximityFor,
  proximityScore,
  ringAngle,
  rssiToDistance,
  shouldAlarm,
} from './radar';

const NOW = 1_750_000_000_000;

describe('presenceFor', () => {
  it('classifies sighting age into the three rings', () => {
    const tag = createTag('Llaves', 'llaves', NOW);
    expect(presenceFor(tag, NOW + 60_000)).toBe('cerca');
    expect(presenceFor(tag, NOW + 30 * 60_000)).toBe('lejos');
    expect(presenceFor(tag, NOW + 2 * 60 * 60_000)).toBe('sin-senal');
  });
});

describe('createTag', () => {
  it('trims the name and starts fresh', () => {
    const tag = createTag('  Mochila  ', 'mochila', NOW);
    expect(tag.name).toBe('Mochila');
    expect(tag.battery).toBe(100);
    expect(tag.lastSeenAt).toBe(NOW);
    expect(tag.id).not.toBe(createTag('Mochila', 'mochila', NOW).id);
  });
});

describe('ringAngle', () => {
  it('is deterministic and within 0-359', () => {
    expect(ringAngle('abc')).toBe(ringAngle('abc'));
    for (const id of ['a', 'xyz-123', 'ffffffff', '']) {
      const angle = ringAngle(id);
      expect(angle).toBeGreaterThanOrEqual(0);
      expect(angle).toBeLessThan(360);
    }
  });
});

describe('lastSeenLabel', () => {
  it('scales from recién to days', () => {
    expect(lastSeenLabel(NOW, NOW + 30_000)).toBe('recién');
    expect(lastSeenLabel(NOW, NOW + 5 * 60_000)).toBe('hace 5m');
    expect(lastSeenLabel(NOW, NOW + 3 * 60 * 60_000)).toBe('hace 3h');
    expect(lastSeenLabel(NOW, NOW + 49 * 60 * 60_000)).toBe('hace 2d');
  });
});

describe('createTag options', () => {
  it('defaults source/alert and accepts overrides', () => {
    const tag = createTag('Inhalador', 'salud', NOW);
    expect(tag.source).toBe('itag');
    expect(tag.sound).toBe('Radar');
    expect(tag.alertDistance).toBe(10);
    expect(tag.alertOnDisconnect).toBe(true);
    expect(tag.connectionStatus).toBe('disconnected');

    const phone = createTag('Mi móvil', 'telefono', NOW, {
      source: 'phone',
      sound: 'Campanilla',
      alertDistance: 2,
    });
    expect(phone.source).toBe('phone');
    expect(phone.sound).toBe('Campanilla');
    expect(phone.alertDistance).toBe(2);
  });
});

describe('kindFromText', () => {
  it('infers a kind from free text', () => {
    expect(kindFromText('Inhalador asma')).toBe('salud');
    expect(kindFromText('Llaves del taller')).toBe('llaves');
    expect(kindFromText('Mi teléfono')).toBe('telefono');
    expect(kindFromText('Perro Toby')).toBe('mascota');
    expect(kindFromText('Cosa rara')).toBe('otro');
  });
});

describe('rssiToDistance', () => {
  it('maps the 1m reference to ~1m and grows as signal weakens', () => {
    expect(rssiToDistance(-59)).toBeCloseTo(1, 1);
    const near = rssiToDistance(-65);
    const far = rssiToDistance(-85);
    expect(far).toBeGreaterThan(near);
    expect(rssiToDistance(-120)).toBeLessThanOrEqual(100);
  });
});

describe('proximityFor', () => {
  it('tiers distance from here to cold', () => {
    expect(proximityFor(0.5).tier).toBe('here');
    expect(proximityFor(2).tier).toBe('very-close');
    expect(proximityFor(5).tier).toBe('near');
    expect(proximityFor(12).tier).toBe('warm');
    expect(proximityFor(40).tier).toBe('cold');
  });
});

describe('proximityScore', () => {
  it('runs from 0 (far/none) to 1 (here)', () => {
    expect(proximityScore(null)).toBe(0);
    expect(proximityScore(0.5)).toBe(1);
    expect(proximityScore(30)).toBe(0);
    const mid = proximityScore(15);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
  });
});

describe('shouldAlarm', () => {
  const cfg = { alertDistance: 2, alertOnDisconnect: true };
  it('fires when distance breaches the radius', () => {
    expect(shouldAlarm(cfg, 3, true)).toBe(true);
    expect(shouldAlarm(cfg, 1.5, true)).toBe(false);
  });
  it('fires on disconnect when configured', () => {
    expect(shouldAlarm(cfg, null, false)).toBe(true);
    expect(shouldAlarm({ alertDistance: 2, alertOnDisconnect: false }, null, false)).toBe(false);
  });
  it('stays quiet when the radius is disabled and connected', () => {
    expect(shouldAlarm({ alertDistance: 0, alertOnDisconnect: false }, 99, true)).toBe(false);
  });
});
