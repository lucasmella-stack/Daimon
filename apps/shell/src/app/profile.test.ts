// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { SETTINGS_STORAGE_KEY } from './identity';
import {
  MAX_PROFILE_ENTRY_CHARS,
  PROFILE_FIELDS,
  WEEK_DAYS,
  emptyDay,
  emptyProfile,
  isQuietTime,
  normalizeProfile,
  privateContextField,
  profilePrompt,
  readProfile,
  systemPromptFor,
  type DayHours,
  type PersonProfile,
  type WeekDayId,
} from './profile';

afterEach(() => localStorage.clear());

function filled(): PersonProfile {
  const profile = emptyProfile();
  profile.entries.work = { text: 'Sonidista y programador', locked: false };
  profile.entries.help = { text: 'Ordenar mi semana', locked: true };
  profile.entries.explain = { text: 'Paso a paso, con ejemplos', locked: false };
  return profile;
}

describe('la ficha', () => {
  it('tiene los cuatro casilleros, en el orden del spec, y arranca vacía y sin candados', () => {
    expect(PROFILE_FIELDS.map((field) => field.label)).toEqual([
      'A qué te dedicás',
      'En qué querés que te ayude',
      'Cómo querés que te explique',
      'En qué querés crecer',
    ]);
    const profile = emptyProfile();
    expect(Object.values(profile.entries)).toEqual(Array(4).fill({ text: '', locked: false }));
    expect(WEEK_DAYS.map((day) => day.label)).toEqual(['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo']);
    expect(Object.keys(profile.week)).toEqual(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
    expect(Object.values(profile.week)).toEqual(Array(7).fill({ workFrom: null, workTo: null, quietFrom: null, quietTo: null }));
  });

  it('cada ficha vacía es un objeto nuevo: editar una no toca la siguiente', () => {
    const first = emptyProfile();
    first.entries.work.text = 'x';
    first.week.mon.workFrom = 9;
    expect(emptyProfile().entries.work.text).toBe('');
    expect(emptyProfile().week.mon.workFrom).toBeNull();
    // Y cada día es su propio objeto: marcar el lunes no marca el martes.
    expect(first.week.tue.workFrom).toBeNull();
  });
});

describe('normalizeProfile', () => {
  // Review Focus 1.
  it.each([undefined, null, 'texto', 7, [], { entries: 'x', week: 4 }])('algo que no es una ficha (%o) da la ficha vacía', (raw) => {
    expect(normalizeProfile(raw)).toEqual(emptyProfile());
  });

  it('conserva lo válido y descarta lo demás, casillero por casillero', () => {
    const profile = normalizeProfile({
      entries: {
        work: { text: 'Sonidista', locked: true },
        help: { text: 42, locked: 'sí' },
        intruso: { text: 'no existe', locked: false },
      },
      week: {
        mon: { workFrom: 9, workTo: 18, quietFrom: 24, quietTo: '7' },
        sat: { workFrom: 10 },
        feriado: { workFrom: 1 },
      },
    });

    expect(profile.entries.work).toEqual({ text: 'Sonidista', locked: true });
    expect(profile.entries.help).toEqual({ text: '', locked: true });
    expect(Object.keys(profile.entries)).toEqual(['work', 'help', 'explain', 'grow']);
    // Review Focus 4: fuera de rango o con otro tipo = sin marcar.
    expect(profile.week.mon).toEqual({ workFrom: 9, workTo: 18, quietFrom: null, quietTo: null });
    // Cada día es independiente: el sábado tiene lo suyo y el martes sigue sin marcar.
    expect(profile.week.sat).toEqual({ ...emptyDay(), workFrom: 10 });
    expect(profile.week.tue).toEqual(emptyDay());
    expect(Object.keys(profile.week)).toEqual(WEEK_DAYS.map((day) => day.id));
  });

  // Un candado es una promesa de privacidad: ante la duda, puesto.
  it.each([
    [true, true],
    ['true', true],
    [1, true],
    ['sí', true],
    [null, true],
    [false, false],
    [undefined, false],
  ])('un candado guardado como %o se lee como puesto: %o', (stored, locked) => {
    const profile = normalizeProfile({ entries: { work: { text: 'Sonidista', locked: stored } } });
    expect(profile.entries.work.locked).toBe(locked);
  });

  it.each([-1, 24, 9.5, Number.NaN])('la hora %o no es una hora', (value) => {
    expect(normalizeProfile({ week: { mon: { workFrom: value } } }).week.mon.workFrom).toBeNull();
  });

  // Review Focus 3.
  it('un casillero más largo que el tope se recorta', () => {
    const profile = normalizeProfile({ entries: { grow: { text: 'a'.repeat(MAX_PROFILE_ENTRY_CHARS + 50), locked: false } } });
    expect(profile.entries.grow.text).toHaveLength(MAX_PROFILE_ENTRY_CHARS);
  });

  it('el recorte no parte un emoji por la mitad', () => {
    const text = 'a'.repeat(MAX_PROFILE_ENTRY_CHARS - 1) + '😀😀';
    const cut = normalizeProfile({ entries: { grow: { text, locked: false } } }).entries.grow.text;

    expect(Array.from(cut)).toHaveLength(MAX_PROFILE_ENTRY_CHARS);
    expect(cut.endsWith('😀')).toBe(true);
  });
});

describe('readProfile', () => {
  it('lee la ficha guardada con el resto de los ajustes', () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ daimonName: 'Hesper', profile: filled() }));
    expect(readProfile()).toEqual(filled());
  });

  // Review Focus 1.
  it('sin ajustes, sin ficha o con los ajustes ilegibles, da la ficha vacía', () => {
    expect(readProfile()).toEqual(emptyProfile());
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ daimonName: 'Hesper' }));
    expect(readProfile()).toEqual(emptyProfile());
    localStorage.setItem(SETTINGS_STORAGE_KEY, '{roto');
    expect(readProfile()).toEqual(emptyProfile());
  });
});

describe('profilePrompt', () => {
  it('lo abierto y lo que tiene candado salen por separado, y nunca mezclados', () => {
    const open = profilePrompt(filled(), false);
    const locked = profilePrompt(filled(), true);

    expect(open).toBe(
      'Lo que sé de la persona con la que trabajo:\n' +
        '- Se dedica a: Sonidista y programador\n' +
        '- Prefiere que le explique así: Paso a paso, con ejemplos',
    );
    expect(locked).toBe('Lo que sé de la persona con la que trabajo:\n- Quiere ayuda con: Ordenar mi semana');
    expect(open).not.toContain('Ordenar mi semana');
    expect(locked).not.toContain('Sonidista');
  });

  // Review Focus 2.
  it('sin nada que decir no dice nada: ni el encabezado', () => {
    expect(profilePrompt(emptyProfile(), false)).toBe('');
    expect(profilePrompt(emptyProfile(), true)).toBe('');
    const blank = emptyProfile();
    blank.entries.work = { text: '   \n ', locked: false };
    expect(profilePrompt(blank, false)).toBe('');
  });

  // Review Focus 3.
  it('un casillero con saltos de línea viaja en una sola línea', () => {
    const profile = emptyProfile();
    profile.entries.grow = { text: 'Inglés\n  y   finanzas ', locked: false };
    expect(profilePrompt(profile, false)).toBe('Lo que sé de la persona con la que trabajo:\n- Quiere crecer en: Inglés y finanzas');
  });

  it('tu semana no viaja nunca, ni abierta ni con candado', () => {
    const profile = filled();
    profile.week.mon = { workFrom: 9, workTo: 18, quietFrom: 22, quietTo: 7 };
    for (const text of [profilePrompt(profile, false), profilePrompt(profile, true)]) {
      expect(text).not.toMatch(/\b(9|18|22|7)\b/);
    }
  });
});

describe('systemPromptFor', () => {
  it('junta la identidad guardada con lo abierto de la ficha; lo que tiene candado no entra', () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ daimonName: 'Hesper', profile: filled() }));

    const prompt = systemPromptFor('chat');

    expect(prompt).toContain('Me llamo Hesper');
    expect(prompt).toContain('Se dedica a: Sonidista y programador');
    expect(prompt).toContain('Prefiere que le explique así: Paso a paso, con ejemplos');
    expect(prompt).not.toContain('Ordenar mi semana');
  });

  it.each(['chat', 'voice', 'automation', 'proactive', 'help'] as const)('acompaña el pedido «%s»', (variant) => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ profile: filled() }));
    expect(systemPromptFor(variant)).toContain('Se dedica a: Sonidista y programador');
  });
});

describe('privateContextField', () => {
  it('lleva lo que tiene candado, y sólo eso', () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ profile: filled() }));

    expect(privateContextField()).toEqual({
      private_context: 'Lo que sé de la persona con la que trabajo:\n- Quiere ayuda con: Ordenar mi semana',
    });
  });

  it('sin nada con candado no agrega el campo', () => {
    expect(privateContextField()).toEqual({});
    const open = filled();
    open.entries.help.locked = false;
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ profile: open }));
    expect(privateContextField()).toEqual({});
  });
});

describe('isQuietTime', () => {
  // El sábado 17/10/2026; el lunes es el 19. Fechas en la hora local: da igual la zona.
  const at = (day: number, hour: number, minute = 0) => new Date(2026, 9, day, hour, minute);
  const weekWith = (patch: Partial<Record<WeekDayId, Partial<DayHours>>>) => {
    const week = emptyProfile().week;
    for (const [id, hours] of Object.entries(patch)) Object.assign(week[id as WeekDayId], hours);
    return week;
  };

  it('sin nada marcado, nunca es hora de no molestar', () => {
    expect(isQuietTime(emptyProfile().week, at(19, 3))).toBe(false);
  });

  it('dentro del horario del día es no molestar; el final no entra', () => {
    const week = weekWith({ mon: { quietFrom: 13, quietTo: 15 } });
    expect(isQuietTime(week, at(19, 12, 59))).toBe(false);
    expect(isQuietTime(week, at(19, 13))).toBe(true);
    expect(isQuietTime(week, at(19, 14, 59))).toBe(true);
    expect(isQuietTime(week, at(19, 15))).toBe(false);
  });

  it('un horario que cruza la medianoche sigue a la madrugada del día siguiente', () => {
    const week = weekWith({ mon: { quietFrom: 22, quietTo: 7 } });
    expect(isQuietTime(week, at(19, 21, 59))).toBe(false);
    expect(isQuietTime(week, at(19, 23))).toBe(true);
    expect(isQuietTime(week, at(20, 3))).toBe(true); // martes a las 3: sigue el del lunes
    expect(isQuietTime(week, at(20, 7))).toBe(false);
    expect(isQuietTime(week, at(19, 3))).toBe(false); // lunes a las 3: el domingo no marcó nada
  });

  it('cada día tiene el suyo: el del sábado no rige el lunes', () => {
    const week = weekWith({ sat: { quietFrom: 0, quietTo: 12 } });
    expect(isQuietTime(week, at(17, 9))).toBe(true);
    expect(isQuietTime(week, at(19, 9))).toBe(false);
  });

  it('a medio marcar (sólo el desde) no cuenta', () => {
    expect(isQuietTime(weekWith({ mon: { quietFrom: 22 } }), at(19, 23))).toBe(false);
  });
});
