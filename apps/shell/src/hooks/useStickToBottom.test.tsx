// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { useStickToBottom } from "./useStickToBottom";

afterEach(cleanup);

function List({ session, items }: { session: string; items: number }) {
  const { ref, onScroll } = useStickToBottom<HTMLDivElement>(session, items);
  return <div data-testid="lista" ref={ref} onScroll={onScroll} />;
}

/** jsdom no mide: se le da un alto de contenido y de ventana a mano. */
function sized(node: HTMLElement, scrollHeight: number, clientHeight = 300) {
  Object.defineProperty(node, "scrollHeight", { configurable: true, value: scrollHeight });
  Object.defineProperty(node, "clientHeight", { configurable: true, value: clientHeight });
}

// Lucas, 3/12: al poder subir en la conversación del editor, una sesión larga abría arriba.
describe("useStickToBottom", () => {
  it("abre en lo último y lo sigue mientras llega contenido", () => {
    const { getByTestId, rerender } = render(<List session="a" items={1} />);
    const lista = getByTestId("lista");
    sized(lista, 2000);
    rerender(<List session="a" items={2} />);
    expect(lista.scrollTop).toBe(2000);
    sized(lista, 2600);
    rerender(<List session="a" items={3} />);
    expect(lista.scrollTop).toBe(2600);
  });

  it("si la persona subió a leer, no la arrastra; otra sesión vuelve al fondo", () => {
    const { getByTestId, rerender } = render(<List session="a" items={1} />);
    const lista = getByTestId("lista");
    sized(lista, 2000);
    rerender(<List session="a" items={2} />);
    lista.scrollTop = 100;
    fireEvent.scroll(lista);
    sized(lista, 2600);
    rerender(<List session="a" items={3} />);
    expect(lista.scrollTop).toBe(100);
    rerender(<List session="b" items={3} />);
    expect(lista.scrollTop).toBe(2600);
  });
});
