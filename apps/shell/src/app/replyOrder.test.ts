import { describe, expect, it } from 'vitest';
import { replyOrder } from '@daimon/core';

describe('replyOrder', () => {
  it('una respuesta vieja que llega después de otra más nueva no vale', () => {
    const order = replyOrder();
    const slow = order.start();
    const quick = order.start();
    expect(order.accept(quick)).toBe(true);
    expect(order.accept(slow)).toBe(false);
  });

  // Con el host lento siempre hay otra en camino: si sólo valiera la última que salió, no valdría ninguna.
  it('vale aunque ya haya salido otra, si esa todavía no llegó', () => {
    const order = replyOrder();
    const first = order.start();
    const second = order.start();
    expect(order.accept(first)).toBe(true);
    order.start();
    expect(order.accept(second)).toBe(true);
  });

  it('se puede preguntar dos veces por la misma: al llegar y al terminar', () => {
    const order = replyOrder();
    const turn = order.start();
    expect(order.accept(turn)).toBe(true);
    expect(order.accept(turn)).toBe(true);
  });

  it('después de un cambio hecho acá, lo que ya había salido no vale y lo que sale después sí', () => {
    const order = replyOrder();
    const before = order.start();
    order.discardPending();
    expect(order.accept(before)).toBe(false);
    expect(order.accept(order.start())).toBe(true);
  });
});
