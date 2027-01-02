// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../hooks/useScreenSignals', () => ({
  useScreenSignals: () => ({ bubble: { state: 'idle', amplitude: 0 } }),
}));
const charla = vi.hoisted(() => ({ unread: false }));
vi.mock('../hooks/useScreenChatDraft', () => ({ useScreenChatDraft: () => ({ unread: charla.unread, draft: '' }) }));
vi.mock('../hooks/useScreenDrag', () => ({
  useScreenDrag: ({ onTap }: { onTap: () => void }) => ({ onClick: () => onTap(), onPointerDown: vi.fn(), onPointerMove: vi.fn() }),
}));
vi.mock('../hooks/useScreenOverlayWindow', () => ({
  useScreenOverlayWindow: () => ({
    view: 'compact',
    chatOpen: false,
    voiceActive: false,
    estela: null,
    looking: false,
    pointer: null,
    talk: { start: vi.fn(), beforeSaid: vi.fn(), onError: vi.fn() },
    error: null,
    tap: overlayWin.tap,
    point: vi.fn(),
    close: overlayWin.close,
    write: overlayWin.write,
    submitChat: vi.fn(),
  }),
}));

type AvisoP = { id: string; titulo: string; text: string; private: boolean; opciones: Array<{ label: string; accion: string; disabled: boolean }> };
const nuevoHook = () => ({
  avisos: [] as AvisoP[],
  vista: 'cerrado' as 'cerrado' | 'lista' | 'aviso',
  abierto: null as AvisoP | null,
  tocarMonitor: vi.fn(),
  abrir: vi.fn(),
  elegir: vi.fn(),
  cerrarTodos: vi.fn(),
});
const avisoPantallita = vi.hoisted(() => ({ hook: null as unknown as ReturnType<typeof nuevoHook> }));
vi.mock('../hooks/useScreenAviso', () => ({ useScreenAviso: () => avisoPantallita.hook }));
const overlayWin = vi.hoisted(() => ({
  tap: null as unknown as ReturnType<typeof vi.fn>,
  close: null as unknown as ReturnType<typeof vi.fn>,
  write: null as unknown as ReturnType<typeof vi.fn>,
}));

const action = vi.hoisted(() => ({
  run: { active: false, line: null as string | null, confirming: false, cloud: null as string | null, answer: vi.fn(), stop: vi.fn() },
}));
vi.mock('../hooks/useScreenActionRun', () => ({ useScreenActionRun: () => action.run }));

const nuevoHx = () => ({
  active: false,
  starting: false,
  confirm: null as { id: string | null; text: string } | null,
  error: null as string | null,
  start: vi.fn(async () => {}),
  stop: vi.fn(async () => {}),
  answer: vi.fn(async () => {}),
});
const hablationx = vi.hoisted(() => ({
  hook: null as unknown as ReturnType<typeof nuevoHx>,
  args: [] as unknown[],
}));
vi.mock('../hooks/useHablationx', () => ({
  useHablationx: (...args: unknown[]) => {
    hablationx.args = args;
    return hablationx.hook;
  },
}));

import { SETTINGS_STORAGE_KEY } from '../app/identity';
import { EYE_STYLE_PALETTES } from './avatar/eyes';
import { ScreenOverlay } from './ScreenOverlay';
import { fireEvent, screen } from '@testing-library/react';

avisoPantallita.hook = nuevoHook();
hablationx.hook = nuevoHx();
overlayWin.tap = vi.fn(async () => {});
overlayWin.close = vi.fn(async () => {});
overlayWin.write = vi.fn(async () => {});

afterEach(() => {
  cleanup();
  action.run = { active: false, line: null, confirming: false, cloud: null, answer: vi.fn(), stop: vi.fn() };
  avisoPantallita.hook = nuevoHook();
  charla.unread = false;
  hablationx.hook = nuevoHx();
  overlayWin.tap = vi.fn(async () => {});
  overlayWin.close = vi.fn(async () => {});
  overlayWin.write = vi.fn(async () => {});
  localStorage.clear();
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('data-ui-tint');
});

const rootGlow = () => document.documentElement.style.getPropertyValue('--color-crt-eye-glow');

describe('ScreenOverlay, la pantallita del escritorio', () => {
  // Es otro webview: el personaje le llega sólo por los ajustes compartidos.
  it('pinta su ventana con el color del personaje y lo sigue cuando cambia en la app', () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ eyeStyle: 'ada' }));
    const { container } = render(<ScreenOverlay />);
    expect(rootGlow()).toBe(EYE_STYLE_PALETTES.ada.glow);
    expect(container.querySelector('[data-eye-style]')?.getAttribute('data-eye-style')).toBe('ada');

    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ eyeStyle: 'marvin' }));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: SETTINGS_STORAGE_KEY }));
    });
    expect(rootGlow()).toBe(EYE_STYLE_PALETTES.marvin.glow);
    expect(container.querySelector('[data-eye-style]')?.getAttribute('data-eye-style')).toBe('marvin');
  });

  // Sin el tema, su tecladito salía con la paleta por defecto y no se parecía a la app.
  it('toma el tema y el color de la app, y los sigue cuando cambian', () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ editorTheme: 'auro-dark', uiHue: null }));
    render(<ScreenOverlay />);
    expect(document.documentElement.getAttribute('data-theme')).toBe('auro-dark');
    expect(document.documentElement.getAttribute('data-ui-tint')).toBe('none');

    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ editorTheme: 'light', uiHue: 40 }));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: SETTINGS_STORAGE_KEY }));
    });
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.hasAttribute('data-ui-tint')).toBe(false);
  });
});

// Pedido de Lucas (6/10): sin tablero. Daimon y dos botones.
describe('ScreenOverlay sin tablero', () => {
  it('muestra tres botones al lado de Daimon: el átomo, señalar y guardarlo', async () => {
    const { findByRole } = render(<ScreenOverlay />);
    const toolbar = await findByRole('toolbar', { name: 'Daimon acompañante' });

    expect([...toolbar.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Hablationx: usá la compu hablándole',
      'Señalar algo de la pantalla',
      'Guardar a Daimon',
    ]);
  });

  it('tocar a Daimon dice lo que va a hacer según cómo se eligió que conteste', () => {
    const voice = render(<ScreenOverlay />);
    expect(voice.getByRole('button', { name: 'Tocá para hablarle' })).toBeTruthy();
    voice.unmount();

    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ companionReply: 'text' }));
    const text = render(<ScreenOverlay />);
    expect(text.getByRole('button', { name: 'Tocá para escribirle' })).toBeTruthy();
  });
});

describe('ScreenOverlay con la caja de escribir abierta', () => {
  // «cuando saco a Daimon no tengo forma de cerrarlo». Con la caja abierta los botones
  // del costado no entran; queda una ✕ suelta al lado del monitor.
  it('igual hay una ✕ al lado del monitor, y guarda a Daimon', async () => {
    const close = vi.fn();
    const hook = await import('../hooks/useScreenOverlayWindow');
    const spy = vi.spyOn(hook, 'useScreenOverlayWindow').mockReturnValue({
      view: 'wide', chatOpen: true, voiceActive: false, estela: null, looking: false, pointer: null,
      talk: { start: vi.fn(), beforeSaid: vi.fn(), onError: vi.fn() }, error: null,
      tap: vi.fn(), point: vi.fn(), close, write: vi.fn(), submitChat: vi.fn(),
    });
    const { getByRole, queryByRole } = render(<ScreenOverlay />);

    expect(queryByRole('toolbar')).toBeNull();
    getByRole('button', { name: 'Guardar a Daimon' }).click();
    expect(close).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});

describe('ScreenOverlay: cuando no pudo mirar la pantalla', () => {
  it('lo dice en un globo al costado, no en una línea cortada bajo el monitor', async () => {
    const hook = await import('../hooks/useScreenOverlayWindow');
    const spy = vi.spyOn(hook, 'useScreenOverlayWindow').mockReturnValue({
      view: 'wide', chatOpen: false, voiceActive: false, estela: null, looking: false, pointer: null,
      talk: { start: vi.fn(), beforeSaid: vi.fn(), onError: vi.fn() },
      error: 'El sistema no me dio la pantalla. Buscá el diálogo con Alt+Tab.',
      tap: vi.fn(), point: vi.fn(), close: vi.fn(), write: vi.fn(), submitChat: vi.fn(),
    });
    const { getByRole, queryByRole } = render(<ScreenOverlay />);

    expect(getByRole('alert').textContent).toContain('El sistema no me dio la pantalla');
    // Con el aviso abierto los botones no entran: vuelven cuando se va.
    expect(queryByRole('toolbar')).toBeNull();
    spy.mockRestore();
  });
});

// mientras la estela mira, se nota en Daimon (brilla del color de la estela) y
// ya no hay un recuadro que dibujar en la pantallita.
describe('ScreenOverlay con la estela prendida', () => {
  // /optimus: hablando, la capa puede irse (la espera) antes de soltar Alt+Z. Daimon deja de
  // brillar, pero señalar sigue apretado: tocarlo corta la estela en curso.
  it('con la estela en curso y la capa ya ida, no brilla pero señalar sigue apretado', async () => {
    const hook = await import('../hooks/useScreenOverlayWindow');
    const spy = vi.spyOn(hook, 'useScreenOverlayWindow').mockReturnValue({
      view: 'compact', chatOpen: false, voiceActive: false, estela: 'voz', looking: false, pointer: null,
      talk: { start: vi.fn(), beforeSaid: vi.fn(), onError: vi.fn() }, error: null,
      tap: vi.fn(), point: vi.fn(), close: vi.fn(), write: vi.fn(), submitChat: vi.fn(),
    });
    const { getByRole } = render(<ScreenOverlay />);

    expect(getByRole('button', { name: /Tocá para/ }).getAttribute('data-looking')).toBeNull();
    expect(getByRole('button', { name: 'Mirando: dibujá lo que querés mostrarle' }).getAttribute('aria-pressed')).toBe('true');
    spy.mockRestore();
  });

  it('Daimon brilla y señalar queda apretado', async () => {
    const hook = await import('../hooks/useScreenOverlayWindow');
    const spy = vi.spyOn(hook, 'useScreenOverlayWindow').mockReturnValue({
      view: 'compact', chatOpen: false, voiceActive: false, estela: 'texto', looking: true, pointer: [2020, 100],
      talk: { start: vi.fn(), beforeSaid: vi.fn(), onError: vi.fn() }, error: null,
      tap: vi.fn(), point: vi.fn(), close: vi.fn(), write: vi.fn(), submitChat: vi.fn(),
    });
    const { getByRole } = render(<ScreenOverlay />);

    expect(getByRole('button', { name: /Tocá para/ }).getAttribute('data-looking')).toBe('true');
    expect(getByRole('button', { name: 'Mirando: dibujá lo que querés mostrarle' })).toBeTruthy();
    spy.mockRestore();
  });
});

// Fases 4–5: mientras Daimon arregla lo que se le señaló, la pantallita lo cuenta y se puede cortar.
describe('ScreenOverlay mientras Daimon actúa en la pantalla', () => {
  it('cuenta en el globo lo que hace y agranda la ventana para eso', async () => {
    action.run = { ...action.run, active: true, line: 'Toco «Guardar».' };
    const hook = await import('../hooks/useScreenOverlayWindow');
    const spy = vi.spyOn(hook, 'useScreenOverlayWindow');
    const { getByRole } = render(<ScreenOverlay />);

    expect(getByRole('status').textContent).toContain('Toco «Guardar».');
    expect(spy).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), true);
    spy.mockRestore();
  });

  it('Parar corta la corrida', () => {
    action.run = { ...action.run, active: true, line: 'Toco «Guardar».' };
    const { getByRole } = render(<ScreenOverlay />);

    getByRole('button', { name: 'Parar' }).click();
    expect(action.run.stop).toHaveBeenCalledTimes(1);
  });

  // La cruz no guarda a Daimon a mitad de una corrida: la corta (la corrida sigue en el host).
  it('la cruz durante una corrida la corta en vez de guardar a Daimon', async () => {
    action.run = { ...action.run, active: true, line: null };
    const close = vi.fn();
    const hook = await import('../hooks/useScreenOverlayWindow');
    const spy = vi.spyOn(hook, 'useScreenOverlayWindow').mockReturnValue({
      view: 'compact', chatOpen: false, voiceActive: false, estela: null, looking: false, pointer: null,
      talk: { start: vi.fn(), beforeSaid: vi.fn(), onError: vi.fn() }, error: null,
      tap: vi.fn(), point: vi.fn(), close, write: vi.fn(), submitChat: vi.fn(),
    });
    const { getByRole } = render(<ScreenOverlay />);

    getByRole('button', { name: 'Guardar a Daimon' }).click();
    expect(action.run.stop).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});


const aviso = (id: string, titulo: string): AvisoP => ({
  id, titulo, text: `texto de ${id}`, private: false,
  opciones: [
    { label: 'Revisar', accion: 'act', disabled: false },
    { label: 'Ahora no', accion: 'dismiss', disabled: false },
  ],
});
const tres = [aviso('a', 'TIENDA: 102 cambios'), aviso('b', 'mi-memoria: 4 cambios'), aviso('c', 'Disco al 91 %')];
// El monitor es el botón con la pista de tocar; los avisos, los de la lista.
const monitor = () => document.querySelector('button[data-looking], button[title^="Tocá"]') as HTMLButtonElement;

describe('ScreenOverlay: los avisos con la app atrás', () => {
  it('aparece con el número, sin abrir nada', () => {
    avisoPantallita.hook.avisos = tres;
    render(<ScreenOverlay />);
    expect(screen.getByLabelText('3 avisos')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Avisos' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Opciones' })).toBeNull();
  });

  it('tocar el monitor abre la lista, no el chat', () => {
    avisoPantallita.hook.avisos = tres;
    render(<ScreenOverlay />);
    fireEvent.click(monitor());
    expect(avisoPantallita.hook.tocarMonitor).toHaveBeenCalledTimes(1);
    expect(overlayWin.tap).not.toHaveBeenCalled();
  });

  it('la lista muestra los tres, uno arriba del otro, y elegir uno lo abre', () => {
    avisoPantallita.hook.avisos = tres;
    avisoPantallita.hook.vista = 'lista';
    render(<ScreenOverlay />);
    const lista = screen.getByRole('list', { name: 'Avisos' });
    expect([...lista.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'TIENDA: 102 cambios', 'mi-memoria: 4 cambios', 'Disco al 91 %',
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'mi-memoria: 4 cambios' }));
    expect(avisoPantallita.hook.abrir).toHaveBeenCalledWith('b');
  });

  it('recién al elegir sale el diálogo con sus opciones, y tocar una avisa a la app', () => {
    avisoPantallita.hook.avisos = tres;
    avisoPantallita.hook.vista = 'aviso';
    avisoPantallita.hook.abierto = tres[1]!;
    render(<ScreenOverlay />);
    expect(screen.getByRole('status').textContent).toBe('texto de b');
    fireEvent.click(screen.getByRole('button', { name: 'Revisar' }));
    expect(avisoPantallita.hook.elegir).toHaveBeenCalledWith('act');
  });

  it('«Responder» abre ahí mismo la caja de escribir, sin mandar a la app (18/12)', () => {
    const pregunta = { ...tres[0]!, opciones: [{ label: 'Responder', accion: 'open', disabled: false }, { label: 'Descartar', accion: 'dismiss', disabled: false }] };
    avisoPantallita.hook.avisos = [pregunta];
    avisoPantallita.hook.vista = 'aviso';
    avisoPantallita.hook.abierto = pregunta;
    render(<ScreenOverlay />);
    fireEvent.click(screen.getByRole('button', { name: 'Responder' }));
    expect(avisoPantallita.hook.elegir).toHaveBeenCalledWith('open');
    expect(overlayWin.write).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(overlayWin.write).toHaveBeenCalledTimes(1);
  });

  it('la cruz quita los avisos (y no guarda a Daimon), cerrado o con la lista abierta', () => {
    avisoPantallita.hook.avisos = tres;
    const { unmount } = render(<ScreenOverlay />);
    fireEvent.click(screen.getByRole('button', { name: 'Quitar los avisos' }));
    expect(avisoPantallita.hook.cerrarTodos).toHaveBeenCalledTimes(1);
    expect(overlayWin.close).not.toHaveBeenCalled();
    unmount();
    avisoPantallita.hook.vista = 'lista';
    render(<ScreenOverlay />);
    // La de la lista (con la ventana ancha, la de costado no se muestra; acá el tamaño es simulado).
    const enLista = screen.getByRole('list', { name: 'Avisos' }).parentElement!;
    fireEvent.click(enLista.querySelector('button[aria-label="Quitar los avisos"]')!);
    expect(avisoPantallita.hook.cerrarTodos).toHaveBeenCalledTimes(2);
  });

  it('sin avisos, tocar el monitor hace lo de siempre y no hay número', () => {
    render(<ScreenOverlay />);
    fireEvent.click(monitor());
    expect(overlayWin.tap).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText(/avisos?$/)).toBeNull();
  });
});

// Lucas (2/1): el globito de mensaje al lado del número estaba de más; alcanza con el número.
describe('ScreenOverlay: una respuesta sin leer cuenta en el mismo número', () => {
  const marcas = () => [...document.querySelectorAll('.crt-led')];

  it('sola, es un 1, sin ícono', () => {
    charla.unread = true;
    render(<ScreenOverlay />);
    expect(marcas().map((m) => m.textContent)).toEqual(['1']);
    expect(marcas()[0]!.querySelector('svg')).toBeNull();
    expect(screen.getByLabelText('Daimon te contestó')).toBe(marcas()[0]);
  });

  it('con avisos, se suma: una marca sola', () => {
    charla.unread = true;
    avisoPantallita.hook.avisos = tres;
    render(<ScreenOverlay />);
    expect(marcas().map((m) => m.textContent)).toEqual(['4']);
  });

  it('con avisos, tocar el monitor muestra primero la respuesta', () => {
    charla.unread = true;
    avisoPantallita.hook.avisos = tres;
    render(<ScreenOverlay />);
    fireEvent.click(monitor());
    expect(overlayWin.write).toHaveBeenCalledTimes(1);
    expect(avisoPantallita.hook.tocarMonitor).not.toHaveBeenCalled();
  });
});

// Lucas (17/12): con Hablationx el monitorcito desaparece y sólo se ve el cursor de Daimon.
describe('ScreenOverlay con Hablationx', () => {
  it('el átomo abre la sesión con el color de ojos del personaje y el nivel de actuar elegido', () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ eyeStyle: 'marvin', companionActLevel: 'confirm_each' }));
    render(<ScreenOverlay />);
    expect(hablationx.args).toEqual([EYE_STYLE_PALETTES.marvin.glow, 'confirm_each']);
    fireEvent.click(screen.getByRole('button', { name: 'Hablationx: usá la compu hablándole' }));
    expect(hablationx.hook.start).toHaveBeenCalledTimes(1);
  });

  // 17/12: no se corta tocando donde estaba el monitor (la gente se olvida): se corta moviendo el
  // mouse, haciendo clic en cualquier lado o diciéndolo. Esa ventana no deja nada.
  it('abierta, no queda nada a la vista: ni monitor, ni botones, ni teclas escondidas', () => {
    hablationx.hook = { ...nuevoHx(), active: true };
    const { container } = render(<ScreenOverlay />);
    expect(container.querySelector('[data-eye-style]')).toBeNull();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('si algo sensible espera, vuelve el monitor sólo para preguntar y el Sí llega', () => {
    hablationx.hook = { ...nuevoHx(), active: true, confirm: { id: 'c1', text: 'Clic en Enviar' } };
    render(<ScreenOverlay />);
    expect(screen.getAllByText('Clic en Enviar').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /^Sí/ }));
    expect(hablationx.hook.answer).toHaveBeenCalledWith(true);
  });
});
