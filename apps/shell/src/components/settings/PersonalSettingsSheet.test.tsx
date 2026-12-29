// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

// La sección Ideas le pregunta al host si el Observador está prendido: sin esto le pega al de la máquina.
vi.mock('../../app/observerApi', () => ({
  getObserver: () => Promise.reject(new Error('sin host en la prueba')),
  setObserver: () => Promise.reject(new Error('sin host en la prueba')),
}));
import { DEFAULT_SETTINGS } from '../../hooks/useDaimonSettings';
import type { AuthSession } from '../../app/auth';
import type { PendingTask } from '../../app/settingsTypes';
import { PersonalSettingsSheet } from './PersonalSettingsSheet';
import { SETTINGS_STEPS } from './settingsSteps';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const SERVER_SESSION: AuthSession = {
  token: 't',
  issuedAt: 0,
  mode: 'server',
  user: { id: 'account:1', email: 'lucas@example.com', username: 'lucas', name: 'Lucas Mella' },
};

function account(session: AuthSession | null = SERVER_SESSION) {
  return { session, updateProfile: vi.fn(async () => {}), changePassword: vi.fn(async () => {}) };
}

function proactive(pendingTasks: PendingTask[] = []) {
  return { pendingTasks, onAcceptTask: vi.fn(), onCompleteTask: vi.fn(), onClearTasks: vi.fn(), onTrigger: vi.fn() };
}

function open(overrides = {}) {
  return render(
    <PersonalSettingsSheet
      open
      settings={DEFAULT_SETTINGS}
      onUpdateSettings={() => {}}
      uiHue={0}
      onUiHueChange={() => {}}
      voiceId="marvin"
      voiceLabel="Marvin"
      onPreviewVoice={() => {}}
      onPregenerate={() => {}}
      onClose={vi.fn()}
      account={account()}
      proactive={proactive()}
      {...overrides}
    />,
  );
}

const nav = () => screen.getByRole('navigation', { name: 'Pasos de ajustes' });
const go = (label: string) => fireEvent.click(within(nav()).getByRole('button', { name: label }));
const text = (value: string) => () => screen.queryAllByText(value)[0] ?? null;

/**
 * El universo, no una muestra: cada cosa que Ajustes tenía antes del recorrido, y el paso
 * que ahora la tiene. Si algo se pierde en la mudanza o aparece en dos pasos, el test lo dice.
 */
const HOME: Record<string, Record<string, () => HTMLElement | null>> = {
  'Tu compañero': {
    identidad: text('Identidad'),
    personaje: () => screen.queryByRole('radiogroup', { name: 'Personaje' }),
    carcasa: () => screen.queryByRole('radiogroup', { name: 'Carcasa' }),
    'escuchar la voz': () => screen.queryByRole('button', { name: /escuchar la voz/i }),
  },
  Vos: {
    cuenta: () => screen.queryByRole('form', { name: 'Datos de la cuenta' }),
    'la ficha': () => screen.queryByRole('textbox', { name: 'A qué te dedicás' }),
    'lo privado en voz de nube': () => screen.queryByRole('switch', { name: 'Que la voz de nube diga las respuestas privadas' }),
  },
  'Cómo te habla': {
    'voz o escrito': () => screen.queryByRole('radiogroup', { name: 'Cómo te contesta' }),
    'interrumpir por voz': () => screen.queryByRole('switch', { name: /interrumpirlo hablando/i }),
    'dónde aparece la ayuda': () =>
      screen.queryByRole('radiogroup', { name: 'Dónde aparece Daimon cuando le pedís ayuda' }),
    'frases pregrabadas': text('Respuestas de Audio Pregrabadas'),
    'sonido del radar': text('Sonido del radar'),
  },
  'Proactividad': {
    'pensamientos proactivos': () => screen.queryByRole('switch', { name: 'Activar pensamientos proactivos' }),
    'tiempo de inactividad': text('Tiempo de inactividad'),
    notificaciones: text('Notificaciones'),
    'tareas pendientes': text('Tareas pendientes'),
    // Lo proactivo en un solo lugar: el horario en que Daimon calla va acá.
    'tu semana': () => screen.queryByRole('spinbutton', { name: 'Lunes: trabajo desde' }),
  },
  'La app': {
    'color de la interfaz': text('Color de la interfaz'),
    tema: text('Tema'),
    fuente: text('Fuente'),
    'horario de noche': () => screen.queryByLabelText('Hora de inicio de la noche'),
  },
};

describe('PersonalSettingsSheet', () => {
  it('son cinco pasos, en el orden del recorrido, y la primera vez abre en el primero', () => {
    open();
    const buttons = within(nav()).getAllByRole('button');

    expect(screen.getByRole('dialog', { name: /ajustes/i })).toBeTruthy();
    expect(buttons.map((button) => button.textContent)).toEqual([
      'Tu compañero',
      'Vos',
      'Cómo te habla',
      'Proactividad',
      'La app',
    ]);
    expect(buttons.map((button) => button.getAttribute('aria-current'))).toEqual(['step', null, null, null, null]);
    expect(SETTINGS_STEPS.map((step) => step.label)).toEqual(Object.keys(HOME));
  });

  it('cada cosa de Ajustes vive en un paso, y sólo en uno', () => {
    // Con lo proactivo encendido y el tema automático se dibuja todo: los tipos de
    // propuestas y el horario de noche sólo aparecen así.
    open({ settings: { ...DEFAULT_SETTINGS, proactiveEnabled: true, editorTheme: 'auto' } });

    for (const { label } of SETTINGS_STEPS) {
      go(label);
      for (const [owner, things] of Object.entries(HOME)) {
        for (const [name, find] of Object.entries(things)) {
          expect(Boolean(find()), `«${name}» en el paso «${label}»`).toBe(owner === label);
        }
      }
    }
  });

  it('en Cómo te habla se elige si contesta por voz o por escrito', () => {
    const onUpdateSettings = vi.fn();
    open({ onUpdateSettings });
    go('Cómo te habla');

    expect(screen.getByRole('radio', { name: 'Por voz' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'Por escrito' }));
    expect(onUpdateSettings).toHaveBeenCalledWith(expect.objectContaining({ companionReply: 'text' }));
  });

  it('las manos arrancan apagadas y los niveles aparecen sólo al prenderlas', () => {
    const onUpdateSettings = vi.fn();
    open({ onUpdateSettings });
    go('Cómo te habla');

    const hands = screen.getByRole('switch', { name: /mouse y el teclado/i });
    expect(hands.getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByRole('radio', { name: /^Cuenta el plan y actúa/ })).toBeNull();
    fireEvent.click(hands);
    expect(onUpdateSettings).toHaveBeenCalledWith(expect.objectContaining({ companionHands: true }));
  });

  it('con las manos prendidas se elige cuánto pregunta, y por defecto cuenta el plan', () => {
    const onUpdateSettings = vi.fn();
    open({ onUpdateSettings, settings: { ...DEFAULT_SETTINGS, companionHands: true } });
    go('Cómo te habla');

    expect(screen.getByRole('radio', { name: /^Cuenta el plan y actúa/ }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: /^Confirma cada paso/ }));
    expect(onUpdateSettings).toHaveBeenCalledWith(expect.objectContaining({ companionActLevel: 'confirm_each' }));
    expect(screen.getByRole('radio', { name: /^Actúa sin contar/ })).toBeTruthy();
  });

  // Review Focus 1: ajustes guardados antes de que existiera la elección.
  it('unos ajustes viejos, sin voz o escrito guardado, muestran Por voz', () => {
    open({ settings: { ...DEFAULT_SETTINGS, companionReply: undefined } });
    go('Cómo te habla');

    expect(screen.getByRole('radio', { name: 'Por voz' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: 'Por escrito' }).getAttribute('aria-checked')).toBe('false');
  });

  // Review Focus 2.
  it('sin cuenta, el paso Vos lo dice en vez de mostrar el formulario', () => {
    open({ account: account(null) });
    go('Vos');

    expect(screen.getByText('Sin cuenta')).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Datos de la cuenta' })).toBeNull();
  });

  it('en Vos, lo que se escribe en la ficha se guarda con el resto de los ajustes', () => {
    const onUpdateSettings = vi.fn();
    open({ onUpdateSettings });
    go('Vos');

    fireEvent.change(screen.getByRole('textbox', { name: 'A qué te dedicás' }), { target: { value: 'Sonidista' } });

    const saved = onUpdateSettings.mock.calls[0]![0];
    expect(saved.profile.entries.work).toEqual({ text: 'Sonidista', locked: false });
    expect(saved.daimonName).toBe(DEFAULT_SETTINGS.daimonName);
  });

  it('en Vos, «Que Daimon me pregunte» abre el recorrido en lugar de la ficha, y al guardar vuelve', () => {
    const onUpdateSettings = vi.fn();
    open({ onUpdateSettings });
    go('Vos');

    fireEvent.click(screen.getByRole('button', { name: 'Que Daimon me pregunte' }));
    expect(screen.getByRole('button', { name: 'Empezar' })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'A qué te dedicás' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Ahora no' }));
    expect(screen.getByRole('textbox', { name: 'A qué te dedicás' })).toBeTruthy();
    expect(onUpdateSettings).not.toHaveBeenCalled();
  });

  it('en Vos, la voz de nube no dice lo privado hasta que la persona lo prende', () => {
    const onUpdateSettings = vi.fn();
    open({ onUpdateSettings });
    go('Vos');

    const toggle = screen.getByRole('switch', { name: 'Que la voz de nube diga las respuestas privadas' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);

    expect(onUpdateSettings).toHaveBeenCalledWith(expect.objectContaining({ cloudVoiceSpeaksPrivate: true }));
  });

  // Review Focus 3.
  it('sin voz para probar, interrumpir por voz sigue estando en Cómo te habla', () => {
    const onUpdateSettings = vi.fn();
    open({ onPreviewVoice: undefined, onUpdateSettings });

    expect(screen.queryByRole('button', { name: /escuchar la voz/i })).toBeNull();
    expect(screen.getByText('Identidad')).toBeTruthy();
    go('Cómo te habla');
    fireEvent.click(screen.getByRole('switch', { name: /interrumpirlo hablando/i }));
    expect(onUpdateSettings).toHaveBeenCalledWith(expect.objectContaining({ voiceBargeIn: true }));
  });

  // La sección de la pantallita de Android se fue con la app de Capacitor (11/11/2026).
  it('Cómo te habla ya no tiene la pantallita de Android y muestra el resto', () => {
    open();
    go('Cómo te habla');

    expect(screen.queryByText('Pantallita fuera de la app')).toBeNull();
    expect(screen.getByRole('radiogroup', { name: 'Cómo te contesta' })).toBeTruthy();
    expect(screen.getByText('Sonido del radar')).toBeTruthy();
  });

  // Review Focus 5.
  it('con Auro el personaje se elige igual y el color de la interfaz queda con el de la marca', () => {
    open({ settings: { ...DEFAULT_SETTINGS, editorTheme: 'auro' } });

    expect(screen.getByRole('radiogroup', { name: 'Personaje' })).toBeTruthy();
    go('La app');
    fireEvent.click(screen.getByRole('button', { name: 'Qué es «Color de la interfaz»' }));
    expect(screen.getByText(/Con Auro la interfaz lleva los colores de su marca/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Color de la interfaz: Blanco y negro' })).toBeNull();
  });

  it('la interfaz ofrece Blanco y negro; los ojos no', () => {
    const onUiHueChange = vi.fn();
    open({ uiHue: 48, onUiHueChange });
    go('La app');

    fireEvent.click(screen.getByRole('button', { name: 'Color de la interfaz: Blanco y negro' }));
    expect(onUiHueChange).toHaveBeenCalledWith(null);
    expect(screen.queryByRole('button', { name: 'Ojos de daimon: Blanco y negro' })).toBeNull();
  });

  // Lucas, 30/9: dónde aparece la ayuda se elige en Ajustes, no en el menú del perfil.
  it('en Cómo te habla se elige dónde aparece la ayuda de Daimon', () => {
    const onUpdateSettings = vi.fn();
    open({ onUpdateSettings });
    go('Cómo te habla');

    const right = screen.getByRole('radio', { name: /abajo a la derecha/i });
    const left = screen.getByRole('radio', { name: /abajo a la izquierda/i });
    expect(right.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(left);
    expect(onUpdateSettings).toHaveBeenCalledWith(expect.objectContaining({ helpCorner: 'bottom-left' }));
  });

  // Lucas, 12/10: lo que Daimon hace por su cuenta es de la persona, no del stack.
  it('en Proactividad se decide lo proactivo y se ven las tareas que propuso', () => {
    const onUpdateSettings = vi.fn();
    const tasks = proactive([{ id: 't1', title: 'Ordenar descargas', description: 'Hay 40 archivos', status: 'pending' }]);
    open({ onUpdateSettings, proactive: tasks });
    go('Proactividad');

    fireEvent.click(screen.getByRole('switch', { name: 'Activar pensamientos proactivos' }));
    expect(onUpdateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ proactiveEnabled: !DEFAULT_SETTINGS.proactiveEnabled }),
    );
    expect(screen.getByText('Ordenar descargas')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Trabajar' }));
    expect(tasks.onAcceptTask).toHaveBeenCalledWith('t1');
  });

  it('en la app, Cómo te habla muestra los atajos del sistema con la tecla que quedó', async () => {
    // La app de escritorio: el Rust contesta qué atajos aprobó GNOME, descritos a su manera.
    const status = {
      bound: [
        ['talk', 'Pulse <Alt>z'],
        ['write', 'Pulse <Alt>x'],
        ['toggle', 'Pulse <Alt>c'],
      ],
      failed: null,
    };
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: vi.fn(async () => status) });
    try {
      open();
      go('Cómo te habla');

      expect(await screen.findByText('Alt+Z')).toBeTruthy();
      expect(screen.getByText('Alt+X')).toBeTruthy();
      expect(screen.getByText('Alt+C')).toBeTruthy();
      // Los atajos viejos de adentro de la app ya no existen.
      expect(screen.queryByText('F2')).toBeNull();
      expect(screen.queryByText(/Llamar asistente humano/)).toBeNull();

      go('La app');
      expect(screen.queryByText('Alt+Z')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('en el navegador no hay atajos globales: no se muestran', () => {
    open();
    go('Cómo te habla');
    expect(screen.queryByText('Atajos')).toBeNull();
    expect(screen.queryByText('Hablarle')).toBeNull();
  });

  // La decisión del spec de septiembre: lo del stack vive en el Cerebro.
  it('ningún paso lleva nada del stack: modelos, proveedores, servicios ni complementos', () => {
    open();

    for (const { label } of SETTINGS_STEPS) {
      go(label);
      for (const forbidden of [/conexiones de modelos/i, /servicios locales/i, /sensei/i, /arquitectura/i, /^Conexiones$/]) {
        expect(screen.queryByText(forbidden), `${forbidden} en «${label}»`).toBeNull();
      }
    }
  });

  it('en ningún paso hay tarjetas, sólo divisorias', () => {
    open();
    const dialog = screen.getByRole('dialog');

    for (const { label } of SETTINGS_STEPS) {
      go(label);
      expect(dialog.querySelector('.rounded-xl.border'), `tarjeta en «${label}»`).toBeNull();
    }
    expect(dialog.querySelector('.divide-y.border-y')).toBeTruthy();
  });

  it('es el panel ancho y abre centrado, no como un slide desde abajo', () => {
    open();
    const dialog = screen.getByRole('dialog');

    expect(dialog.className).toContain('max-w-4xl');
    expect(dialog.className).toContain('rounded-2xl');
    expect(dialog.className).not.toContain('rounded-t-2xl');
  });

  it('cerrado no monta nada', () => {
    open({ open: false });

    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('PersonalSettingsSheet: tamaño de letra', () => {
  it('se agranda y se achica desde Tu compañero', () => {
    const onUpdateSettings = vi.fn();
    open({ onUpdateSettings });
    go('Tu compañero');

    fireEvent.click(screen.getByRole('button', { name: 'Agrandar la letra' }));
    expect(onUpdateSettings.mock.calls.at(-1)![0].fontScale).toBe(110);
    fireEvent.click(screen.getByRole('button', { name: 'Achicar la letra' }));
    expect(onUpdateSettings.mock.calls.at(-1)![0].fontScale).toBe(90);
  });
});

describe('PersonalSettingsSheet · primer arranque (etapa 4)', () => {
  const stepTitle = () => screen.getByText(/^Paso \d de 5$/).textContent;

  it('recorre los cinco pasos con Siguiente y Atrás, y Listo termina', () => {
    const onFinish = vi.fn();
    open({ guided: { onFinish } });
    expect(within(nav()).getAllByRole('button')[0]?.textContent).toBe('1Tu compañero');

    expect(stepTitle()).toBe('Paso 1 de 5');
    expect(screen.queryByRole('button', { name: 'Atrás' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(stepTitle()).toBe('Paso 2 de 5');
    fireEvent.click(screen.getByRole('button', { name: 'Atrás' }));
    expect(stepTitle()).toBe('Paso 1 de 5');

    for (let i = 0; i < 4; i += 1) fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(stepTitle()).toBe('Paso 5 de 5');
    expect(screen.queryByRole('button', { name: 'Siguiente' })).toBeNull();
    expect(onFinish).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Listo' }));
    expect(onFinish).toHaveBeenCalledTimes(1);
    // Nube es lo que se ve elegido de entrada: aceptarlo así también lleva a poner la clave.
    expect(onFinish).toHaveBeenLastCalledWith('cloud');
  });

  it('se puede saltar desde cualquier paso', () => {
    const onFinish = vi.fn();
    open({ guided: { onFinish } });

    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    fireEvent.click(screen.getByRole('button', { name: 'Saltar por ahora' }));

    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it('al terminar dice con qué eligió pensar; si saltó sin elegir, nada', () => {
    const onFinish = vi.fn();
    const { unmount } = open({ guided: { onFinish } });
    fireEvent.click(screen.getByRole('button', { name: 'Saltar por ahora' }));
    expect(onFinish).toHaveBeenLastCalledWith(null);
    unmount();

    open({ guided: { onFinish } });
    fireEvent.click(screen.getByRole('radio', { name: 'Nube' }));
    fireEvent.click(screen.getByRole('button', { name: 'Saltar por ahora' }));
    expect(onFinish).toHaveBeenLastCalledWith('cloud');
    fireEvent.click(screen.getByRole('radio', { name: 'En mi PC' }));
    fireEvent.click(screen.getByRole('button', { name: 'Saltar por ahora' }));
    expect(onFinish).toHaveBeenLastCalledWith('pc');
  });

  it('con qué piensa se elige en Tu compañero sólo en el primer arranque', () => {
    const { unmount } = open({ guided: { onFinish: vi.fn() } });
    expect(screen.getByRole('radiogroup', { name: 'Con qué piensa' })).toBeTruthy();
    unmount();

    open();
    expect(screen.queryByRole('radiogroup', { name: 'Con qué piensa' })).toBeNull();
    expect(screen.queryByText(/^Paso \d de 5$/)).toBeNull();
  });
});
