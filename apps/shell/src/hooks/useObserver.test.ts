// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ suggestIdea: vi.fn() }));
vi.mock('../app/observerApi', () => api);

import { dismissObserver, observe, observerState, openIdea } from './useObserver';

const idea = (suggestion: string | null) => ({ suggestion, source: 'local', model: 'qwen3-vl', memories: 1 });

beforeEach(() => {
  document.body.innerHTML = '<main><p>Editor — 2 tests fallando</p></main>';
});
afterEach(() => {
  dismissObserver();
  vi.clearAllMocks();
  document.body.innerHTML = '';
});

describe('useObserver: pedirle una idea al Observador', () => {
  it('a mano: muestra que piensa y abre la idea cuando llega, con lo que hay en pantalla', async () => {
    let resolve!: (value: unknown) => void;
    api.suggestIdea.mockReturnValue(new Promise((r) => (resolve = r)));

    const pending = observe('manual', 'Editor', 'Marvin');
    expect(observerState()).toEqual({ phase: 'thinking', idea: null, open: true });
    resolve(idea('Corré el test del lanzador.'));

    expect(await pending).toBe(true);
    expect(observerState()).toEqual({ phase: 'ready', idea: 'Corré el test del lanzador.', open: true });
    expect(api.suggestIdea).toHaveBeenCalledWith({
      section: 'Editor', screen: 'Editor — 2 tests fallando', focus: null, name: 'Marvin', trigger: 'manual',
    });
  });

  // Por su cuenta no interrumpe: la idea espera cerrada, con el globito de aviso.
  it('por un disparador automático la idea queda esperando, sin abrirse', async () => {
    api.suggestIdea.mockResolvedValue(idea('Ese error ya pasó el 27/9.'));

    expect(await observe('error', 'Editor', 'Marvin')).toBe(true);
    expect(observerState()).toEqual({ phase: 'ready', idea: 'Ese error ya pasó el 27/9.', open: false });

    openIdea();
    expect(observerState().open).toBe(true);
  });

  it('sin nada útil: a mano lo dice; por su cuenta no aparece', async () => {
    api.suggestIdea.mockResolvedValue(idea(null));

    expect(await observe('manual', 'Editor', 'Marvin')).toBe(false);
    expect(observerState().phase).toBe('empty');
    dismissObserver();

    expect(await observe('stuck', 'Editor', 'Marvin')).toBe(false);
    expect(observerState().phase).toBe('idle');
  });

  it('si el modelo falla: a mano lo dice; por su cuenta se calla', async () => {
    api.suggestIdea.mockRejectedValue(new Error('the observer is off'));

    await observe('manual', 'Editor', 'Marvin');
    expect(observerState()).toEqual({ phase: 'error', idea: null, open: true });
    dismissObserver();

    await observe('error', 'Editor', 'Marvin');
    expect(observerState().phase).toBe('idle');
  });

  it('un disparador automático no pisa una idea a la vista ni un pedido en curso', async () => {
    api.suggestIdea.mockResolvedValue(idea('Primera idea.'));
    await observe('manual', 'Editor', 'Marvin');
    api.suggestIdea.mockClear();

    expect(await observe('error', 'Editor', 'Marvin')).toBe(false);

    expect(api.suggestIdea).not.toHaveBeenCalled();
    expect(observerState().idea).toBe('Primera idea.');
  });

  it('una respuesta que llega después de cerrar no revive el globo', async () => {
    let resolve!: (value: unknown) => void;
    api.suggestIdea.mockReturnValue(new Promise((r) => (resolve = r)));
    const pending = observe('manual', 'Editor', 'Marvin');

    dismissObserver();
    resolve(idea('Llegué tarde.'));

    expect(await pending).toBe(false);
    expect(observerState().phase).toBe('idle');
  });

  // El Observador lee el texto de la app. Lo que la persona señala es para SU próximo mensaje
  // y lo ve el modelo de la Vista, no el del Observador (que se elige aparte).
  it('el pedido nunca lleva una imagen', async () => {
    api.suggestIdea.mockResolvedValue(idea('Mirá el traceback.'));

    await observe('manual', 'Editor', 'Marvin');

    expect('image' in (api.suggestIdea.mock.calls[0]?.[0] ?? { image: 1 })).toBe(false);
  });

  // El 5/10 Lucas tocó "Ideas" siete veces: cada toque tiraba el pedido anterior y
  // empezaba otro de 9 s, así que la idea no llegaba nunca.
  it('pedir de nuevo mientras piensa no reinicia: se espera la idea que ya viene', async () => {
    let resolve!: (value: unknown) => void;
    api.suggestIdea.mockReturnValue(new Promise((r) => (resolve = r)));
    const first = observe('manual', 'Editor', 'Marvin');

    expect(await observe('manual', 'Editor', 'Marvin')).toBe(false);
    expect(api.suggestIdea).toHaveBeenCalledTimes(1);
    expect(observerState().phase).toBe('thinking');

    resolve(idea('La primera idea llegó igual.'));
    expect(await first).toBe(true);
    expect(observerState()).toMatchObject({ phase: 'ready', idea: 'La primera idea llegó igual.', open: true });
  });

  it('con una idea ya a la vista, pedir otra sí busca una nueva', async () => {
    api.suggestIdea.mockResolvedValueOnce(idea('Primera.')).mockResolvedValueOnce(idea('Segunda.'));
    await observe('manual', 'Editor', 'Marvin');

    expect(await observe('manual', 'Editor', 'Marvin')).toBe(true);
    expect(observerState().idea).toBe('Segunda.');
  });
});
