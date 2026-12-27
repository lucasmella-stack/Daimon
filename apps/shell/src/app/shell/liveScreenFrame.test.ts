import { describe, expect, it } from 'vitest';

import { createLiveFrameStore, POINTED_FRAME_TTL_MS } from './liveScreenFrame';

// "Señalar": lo que la persona apuntó acompaña SU próximo mensaje, una sola vez.
describe('liveScreenFrame: lo señalado', () => {
  it('sin nada señalado, el mensaje no lleva imagen', () => {
    expect(createLiveFrameStore().fresh(0)).toBeNull();
  });

  it('lo señalado espera al próximo mensaje aunque pase un rato', () => {
    const frames = createLiveFrameStore();
    frames.point('señalado', 1_000);
    expect(frames.fresh(POINTED_FRAME_TTL_MS)).toBe('señalado');
  });

  it('señalar otra cosa reemplaza lo anterior', () => {
    const frames = createLiveFrameStore();
    frames.point('primero', 0);
    frames.point('segundo', 1_000);
    expect(frames.fresh(2_000)).toBe('segundo');
  });

  it('se gasta con el mensaje que lo llevó: el siguiente no lo repite', () => {
    const frames = createLiveFrameStore();
    frames.point('señalado', 0);
    expect(frames.fresh(1_000)).toBe('señalado');
    frames.consumePointed('señalado');
    expect(frames.fresh(2_000)).toBeNull();
  });

  it('algo señalado hace mucho ya no es "esto": se olvida', () => {
    const frames = createLiveFrameStore();
    frames.point('señalado', 0);
    expect(frames.fresh(POINTED_FRAME_TTL_MS + 1)).toBeNull();
  });

  // Un turno con imagen puede tardar; si mientras tanto se señala otra cosa, al terminar
  // el turno viejo no se puede llevar puesto lo nuevo.
  it('gastar lo señalado sólo gasta ESA imagen, no una señalada después', () => {
    const frames = createLiveFrameStore();
    frames.point('primero', 0);
    const sent = frames.fresh(1)!;
    frames.point('segundo', 2);

    frames.consumePointed(sent);

    expect(frames.fresh(3)).toBe('segundo');
    frames.consumePointed('segundo');
    expect(frames.fresh(4)).toBeNull();
  });

  it('cerrar la pantallita o cambiar de conversación lo descarta', () => {
    const frames = createLiveFrameStore();
    frames.point('señalado', 0);
    frames.reset();
    expect(frames.fresh(1)).toBeNull();
  });

  it('cada store es suyo: lo señalado en uno no aparece en otro', () => {
    const a = createLiveFrameStore();
    a.point('a', 0);
    expect(createLiveFrameStore().fresh(1)).toBeNull();
  });

  it('guarda el punto señalado junto a la imagen, y se gasta con ella', () => {
    const frames = createLiveFrameStore();
    frames.point('señalado', 0, [2020, 100]);
    expect(frames.freshPointer(1)).toEqual([2020, 100]);
    frames.consumePointed('señalado');
    expect(frames.freshPointer(2)).toBeNull();
  });

  it('señalar sin punto no deja el punto de antes', () => {
    const frames = createLiveFrameStore();
    frames.point('primero', 0, [10, 10]);
    frames.point('segundo', 1);
    expect(frames.freshPointer(2)).toBeNull();
  });
});
