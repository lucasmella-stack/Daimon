// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const tauri = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => tauri);

import { __resetScreenCaptureForTests, grabScreens, openScreenStream, sendPointedFrame, stopScreenStream } from './screenCapture';

const LAPTOP = { x: 0, y: 359, width: 1920, height: 1080, image: 'CUADRO' };
const ACER = { x: 1920, y: 0, width: 1920, height: 1080, image: 'ACER' };

/** Lo que contesta el Rust: `commands` por nombre. */
function native(commands: Record<string, unknown>) {
  tauri.invoke.mockImplementation(async (name: string) => {
    if (!(name in commands)) throw new Error(`comando inesperado: ${name}`);
    const value = commands[name];
    if (value instanceof Error) throw value.message;
    return value;
  });
}
const called = (name: string) => tauri.invoke.mock.calls.filter(([command]) => command === name).length;

const getDisplayMedia = vi.fn();
beforeEach(() => {
  __resetScreenCaptureForTests();
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia } });
});
afterEach(() => vi.clearAllMocks());

// En el Linux de Lucas `getDisplayMedia` no entrega la pantalla (el diálogo de GNOME no se
// engancha a la ventana X11 de Daimon). Ahí la pantalla se le pide al sistema desde el Rust.
describe('captura nativa (Linux): la pantalla se le pide al sistema, no a la ventana', () => {
  it('con el permiso ya dado, abrir no hace nada y señalar captura en el momento', async () => {
    native({ screen_capture_native: true, screen_capture_ready: true, capture_screens: [LAPTOP], send_screen_frame: undefined });

    await openScreenStream();
    expect(called('capture_screens')).toBe(0);
    expect(getDisplayMedia).not.toHaveBeenCalled();

    expect(await grabScreens()).toEqual([LAPTOP]);
  });

  // La estela señala en cualquiera de las pantallas compartidas: llegan todas, con su lugar.
  it('captura todas las pantallas compartidas, cada una con su lugar en el escritorio', async () => {
    native({ screen_capture_native: true, screen_capture_ready: true, capture_screens: [LAPTOP, ACER] });

    expect(await grabScreens()).toEqual([LAPTOP, ACER]);
  });

  // La primera vez el sistema muestra su diálogo. Se pide al ABRIR, antes de prender la
  // estela: si saliera al capturar, quedaría debajo de la capa que toma el mouse.
  it('la primera vez pide el permiso al abrir, no al capturar', async () => {
    native({ screen_capture_native: true, screen_capture_ready: false, capture_screens: [{ ...LAPTOP, image: 'PRIMERA' }] });

    await openScreenStream();

    expect(called('capture_screens')).toBe(1);
  });

  it('si la persona no acepta, el motivo del sistema llega tal cual', async () => {
    native({ screen_capture_native: true, screen_capture_ready: false, capture_screens: new Error('No aceptaste compartir la pantalla.') });

    await expect(openScreenStream()).rejects.toThrow('No aceptaste compartir la pantalla.');
  });

  it('un fallo al capturar también llega con su motivo', async () => {
    native({ screen_capture_native: true, screen_capture_ready: true, capture_screens: new Error('No se pudo capturar la pantalla: la pantalla no mandó ninguna imagen.') });
    await openScreenStream();

    await expect(grabScreens()).rejects.toThrow('la pantalla no mandó ninguna imagen');
  });

  it('cerrar no deja nada abierto: cada captura es un pedido suelto', async () => {
    native({ screen_capture_native: true, screen_capture_ready: true, capture_screens: [LAPTOP] });
    await openScreenStream();
    expect(() => stopScreenStream()).not.toThrow();
  });
});

// Optimus (6/10): un tropiezo al preguntar dejaba la captura en "no nativa" toda la sesión,
// y en Linux eso es volver al camino que no anda.
describe('saber si la captura es nativa', () => {
  it('un fallo al preguntar no queda grabado: la próxima vez se vuelve a preguntar', async () => {
    getDisplayMedia.mockRejectedValue(Object.assign(new Error('cancelado'), { name: 'NotAllowedError' }));
    tauri.invoke.mockRejectedValueOnce(new Error('todavía arrancando'));
    await expect(openScreenStream()).rejects.toThrow('cancelado');

    native({ screen_capture_native: true, screen_capture_ready: true, capture_screens: [LAPTOP] });
    expect(await grabScreens()).toEqual([LAPTOP]);
  });

  it('una respuesta clara sí se recuerda: no se pregunta en cada captura', async () => {
    native({ screen_capture_native: true, screen_capture_ready: true, capture_screens: [LAPTOP] });
    await grabScreens();
    await grabScreens();
    expect(called('screen_capture_native')).toBe(1);
  });
});

describe('sin captura nativa (Windows, navegador): sigue el camino de siempre', () => {
  it('si el Rust dice que no es nativa, se le pide la pantalla a la ventana', async () => {
    native({ screen_capture_native: false });
    getDisplayMedia.mockRejectedValue(Object.assign(new Error('cancelado'), { name: 'NotAllowedError' }));

    await expect(openScreenStream()).rejects.toThrow('cancelado');
    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
    expect(called('capture_screens')).toBe(0);
  });

  it('sin captura nativa y sin la pantalla abierta, no hay ninguna pantalla para mirar', async () => {
    native({ screen_capture_native: false });

    expect(await grabScreens()).toEqual([]);
  });

  it('fuera de Tauri (no hay a quién preguntarle) tampoco se rompe', async () => {
    tauri.invoke.mockRejectedValue(new Error('no hay Tauri'));
    getDisplayMedia.mockRejectedValue(Object.assign(new Error('cancelado'), { name: 'NotAllowedError' }));

    await expect(openScreenStream()).rejects.toThrow('cancelado');
    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
  });
});

describe('lo señalado viaja con su punto', () => {
  it('el punto va pegado a la imagen, después de un |', async () => {
    native({ send_screen_frame: undefined });

    await sendPointedFrame('IMAGEN', [2020, 100]);
    await sendPointedFrame('OTRA');

    const sent = vi.mocked(tauri.invoke).mock.calls.filter(([name]) => name === 'send_screen_frame').map(([, args]) => args);
    expect(sent).toEqual([{ image: 'IMAGEN|2020,100' }, { image: 'OTRA' }]);
  });
});
