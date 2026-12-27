// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { SETTINGS_STORAGE_KEY } from '../app/identity';
import { emptyProfile } from '../app/profile';
import { readInitialSettings, useDaimonSettings } from './useDaimonSettings';

function save(blob: Record<string, unknown>) {
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(blob));
}

describe('useDaimonSettings — tema y fuente', () => {
  beforeEach(() => localStorage.clear());

  it('el tamaño de letra guardado se respeta y uno roto vuelve al normal', () => {
    save({ fontScale: 150 });
    expect(readInitialSettings().fontScale).toBe(150);
    save({ fontScale: 7 });
    expect(readInitialSettings().fontScale).toBe(100);
    localStorage.clear();
    expect(readInitialSettings().fontScale).toBe(100);
  });

  it('sin nada guardado: tema automático y la letra de Daimon', () => {
    const [settings] = renderHook(() => useDaimonSettings()).result.current;
    expect(settings.editorTheme).toBe('auto');
    expect(settings.uiFont).toBe('daimon');
  });

  it('un blob viejo sin uiFont recibe el default y conserva editorTheme: monokai tal cual', () => {
    save({ editorTheme: 'monokai', nightStartHour: 21 });
    const [settings] = renderHook(() => useDaimonSettings()).result.current;
    expect(settings.editorTheme).toBe('monokai');
    expect(settings.uiFont).toBe('daimon');
    expect(settings.nightStartHour).toBe(21);
  });

  it('valores desconocidos de tema o fuente vuelven al default en vez de romper el CSS', () => {
    save({ editorTheme: 'solarized', uiFont: 'comic-sans' });
    const [settings] = renderHook(() => useDaimonSettings()).result.current;
    expect(settings.editorTheme).toBe('auto');
    expect(settings.uiFont).toBe('daimon');
  });

  it('JetBrains guardado (la vieja de fábrica) pasa una vez a Daimon; elegida después, se queda', () => {
    save({ uiFont: 'jetbrains' });
    expect(readInitialSettings().uiFont).toBe('daimon');
    save({ uiFont: 'jetbrains', uiFontDaimonMigrated: true });
    expect(readInitialSettings().uiFont).toBe('jetbrains');
    save({ uiFont: 'manrope' });
    expect(readInitialSettings().uiFont).toBe('manrope');
  });

  it('un filtro nuevo y una fuente elegida se respetan', () => {
    save({ editorTheme: 'monokai-ristretto', uiFont: 'manrope' });
    const [settings] = renderHook(() => useDaimonSettings()).result.current;
    expect(settings.editorTheme).toBe('monokai-ristretto');
    expect(settings.uiFont).toBe('manrope');
  });
});

describe('useDaimonSettings — voz', () => {
  it('interrumpir a Daimon por voz viene apagado (con parlante el micrófono lo oye a él)', () => {
    localStorage.clear();
    const { result } = renderHook(() => useDaimonSettings());
    expect(result.current[0].voiceBargeIn).toBe(false);
  });

  // Marvin con XTTS en CPU tarda ~3,6 veces lo que dura el audio: la voz salía
  // cortada. Lucas eligió su misma voz de Marvin en Piper (29/9), una sola vez.
  it('quien tenía a Marvin con XTTS pasa a Marvin en Piper', () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ voiceProfileId: 'marvin' }));
    const [settings] = renderHook(() => useDaimonSettings()).result.current;
    expect(settings.voiceProfileId).toBe('marvin-piper');
  });

  it('la migración es de una sola vez: si después elige XTTS a propósito, se respeta', () => {
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ voiceProfileId: 'marvin', voicePiperMigrated: true }),
    );
    const [settings] = renderHook(() => useDaimonSettings()).result.current;
    expect(settings.voiceProfileId).toBe('marvin');
  });

  it('otra voz elegida no se toca', () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ voiceProfileId: 'daniela' }));
    const [settings] = renderHook(() => useDaimonSettings()).result.current;
    expect(settings.voiceProfileId).toBe('daniela');
  });
});

describe('useDaimonSettings — la ayuda de Daimon', () => {
  it('aparece abajo a la derecha si no se eligió', () => {
    localStorage.clear();
    const [settings] = renderHook(() => useDaimonSettings()).result.current;
    expect(settings.helpCorner).toBe('bottom-right');
  });

  it('respeta abajo a la izquierda y descarta un valor que no existe', () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ helpCorner: 'bottom-left' }));
    expect(renderHook(() => useDaimonSettings()).result.current[0].helpCorner).toBe('bottom-left');
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ helpCorner: 'arriba' }));
    expect(renderHook(() => useDaimonSettings()).result.current[0].helpCorner).toBe('bottom-right');
  });
});

describe('useDaimonSettings — el modo híbrido se retiró', () => {
  beforeEach(() => localStorage.clear());

  it('quien lo tenía guardado vuelve a local, no a la nube', () => {
    save({ modelMode: 'hybrid' });
    const [settings] = renderHook(() => useDaimonSettings()).result.current;
    expect(settings.modelMode).toBe('local');
  });

  it('el id viejo "hybrid-auto" también cae en local', () => {
    save({ chatModel: 'hybrid-auto' });
    const [settings] = renderHook(() => useDaimonSettings()).result.current;
    expect(settings.modelMode).toBe('local');
  });

  it('nube guardada se respeta', () => {
    save({ modelMode: 'cloud' });
    const [settings] = renderHook(() => useDaimonSettings()).result.current;
    expect(settings.modelMode).toBe('cloud');
  });
});

describe('useDaimonSettings — el modo Sensei se retiró', () => {
  beforeEach(() => localStorage.clear());

  it('un senseiMode guardado se lee sin romper y no se vuelve a escribir', () => {
    save({ senseiMode: true, modelMode: 'cloud', nightStartHour: 22 });
    const [settings] = renderHook(() => useDaimonSettings()).result.current;
    expect(settings).not.toHaveProperty('senseiMode');
    expect(settings.modelMode).toBe('cloud');
    expect(settings.nightStartHour).toBe(22);
    expect(JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '{}')).not.toHaveProperty('senseiMode');
  });
});

describe('useDaimonSettings — personaje y color de la interfaz', () => {
  beforeEach(() => localStorage.clear());

  it('sin elegir, la interfaz es blanco y negro y el personaje es daimon', () => {
    save({});
    const [settings] = renderHook(() => useDaimonSettings()).result.current;
    expect(settings.uiHue).toBeNull();
    expect(settings.eyeStyle).toBe('daimon');
  });

  it('una vez elegido, el color de la interfaz se conserva', () => {
    save({ uiHue: 246 });
    const [settings] = renderHook(() => useDaimonSettings()).result.current;
    expect(settings.uiHue).toBe(246);
  });

  it('un personaje guardado que no existe vuelve a daimon', () => {
    save({ eyeStyle: 'freddy' });
    const [settings] = renderHook(() => useDaimonSettings()).result.current;
    expect(settings.eyeStyle).toBe('daimon');
  });

  it('sin elegir la carcasa es la crema, y un color que no existe vuelve a la crema', () => {
    save({});
    expect(renderHook(() => useDaimonSettings()).result.current[0].shellColor).toBe('crema');
    save({ shellColor: 'fucsia' });
    expect(renderHook(() => useDaimonSettings()).result.current[0].shellColor).toBe('crema');
    save({ shellColor: 'grafito' });
    expect(renderHook(() => useDaimonSettings()).result.current[0].shellColor).toBe('grafito');
  });

  it('el color de ojos viejo (screenHue, y antes orbHue) se lee y se descarta', () => {
    save({ screenHue: 48, orbHue: 12, uiHue: 246 });
    renderHook(() => useDaimonSettings());
    const stored = JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '{}') as Record<string, unknown>;
    expect(stored).not.toHaveProperty('screenHue');
    expect(stored).not.toHaveProperty('orbHue');
    expect(stored.uiHue).toBe(246);
  });
});

describe('useDaimonSettings — la ficha', () => {
  // Review Focus 1.
  it('unos ajustes guardados antes de que existiera la ficha la reciben vacía', () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ daimonName: 'Hesper' }));
    expect(readInitialSettings().profile).toEqual(emptyProfile());
  });

  it('una ficha guardada se conserva, y lo inválido se descarta', () => {
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ profile: { entries: { work: { text: 'Sonidista', locked: true } }, week: { mon: { workFrom: 30 } } } }),
    );
    const { profile } = readInitialSettings();
    expect(profile.entries.work).toEqual({ text: 'Sonidista', locked: true });
    expect(profile.week.mon.workFrom).toBeNull();
  });
});

describe('useDaimonSettings: las manos afuera', () => {
  beforeEach(() => localStorage.clear());

  it('arrancan apagadas y en "cuenta el plan y actúa"', () => {
    const settings = readInitialSettings();
    expect(settings.companionHands).toBe(false);
    expect(settings.companionActLevel).toBe('plan_then_act');
  });

  it('sólo un true guardado las prende; un nivel desconocido vuelve al de por defecto', () => {
    save({ companionHands: 'sí', companionActLevel: 'a-lo-loco' });
    const settings = readInitialSettings();
    expect(settings.companionHands).toBe(false);
    expect(settings.companionActLevel).toBe('plan_then_act');

    save({ companionHands: true, companionActLevel: 'act_silently' });
    expect(readInitialSettings()).toMatchObject({ companionHands: true, companionActLevel: 'act_silently' });
  });
});

describe('useDaimonSettings — dos ventanas', () => {
  it('lo que guarda la otra ventana se toma acá, en vez de pisarlo con la copia vieja', () => {
    const { result } = renderHook(() => useDaimonSettings());
    expect(result.current[0].editorTheme).not.toBe('monokai');
    const fromOther = JSON.stringify({ ...result.current[0], editorTheme: 'monokai' });
    act(() => {
      localStorage.setItem(SETTINGS_STORAGE_KEY, fromOther);
      window.dispatchEvent(new StorageEvent('storage', { key: SETTINGS_STORAGE_KEY, newValue: fromOther }));
    });
    expect(result.current[0].editorTheme).toBe('monokai');
    expect(JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '{}').editorTheme).toBe('monokai');
  });
});
