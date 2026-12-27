// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { GroupStyleContext } from './groupStyle';
import { Group, Page, Row } from './panel';

afterEach(cleanup);

describe('Group', () => {
  it('suelto es una tarjeta; dentro de un contenedor (flat) son sólo divisorias', () => {
    const card = render(<Group label="Cuenta"><Row title="Nombre" /></Group>);
    expect(card.container.querySelector('.rounded-xl.border')).toBeTruthy();
    cleanup();

    const flat = render(
      <GroupStyleContext.Provider value="flat">
        <Group label="Cuenta"><Row title="Nombre" /></Group>
      </GroupStyleContext.Provider>,
    );
    expect(flat.container.querySelector('.rounded-xl')).toBeNull();
    expect(flat.container.querySelector('.divide-y.border-y')).toBeTruthy();
  });
});

describe('Page', () => {
  // En el Cerebro las divisorias tienen que tocar los bordes: la
  // página no pone margen lateral en modo plano; el margen lo lleva cada fila.
  it('en modo plano no pone margen lateral: las líneas llegan a los bordes', () => {
    const { container } = render(
      <GroupStyleContext.Provider value="flat">
        <Page title="Stack"><Group label="Servicios"><Row title="Host" /></Group></Page>
      </GroupStyleContext.Provider>,
    );
    const page = container.firstElementChild as HTMLElement;
    expect(page.className).not.toMatch(/\bpx-|\bsm:px-|\blg:px-/);
  });

  it('suelta (en Ajustes) conserva su margen', () => {
    const { container } = render(<Page title="Cuenta"><Row title="Nombre" /></Page>);
    expect((container.firstElementChild as HTMLElement).className).toMatch(/\bpx-4\b/);
  });

  it('sin título ni descripción no dibuja cabecera', () => {
    const { container } = render(<Page><Row title="Nombre" /></Page>);
    expect(container.querySelector('h2')).toBeNull();
  });
});

describe("Group y Row con ayuda", () => {
  it("la explicación no va escrita: sale en un cartelito al tocar el signo de pregunta del título", () => {
    render(
      <Group label="Límites" help="Los topes de cada corrida.">
        <Row title="Pasos máximos" help="Cuántas acciones puede hacer." />
      </Group>,
    );
    expect(screen.queryByText("Los topes de cada corrida.")).toBeNull();
    expect(screen.queryByText("Cuántas acciones puede hacer.")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Qué es «Límites»" }));
    expect(screen.getByRole("dialog", { name: "Límites" }).textContent).toBe("Los topes de cada corrida.");
    fireEvent.click(screen.getByRole("button", { name: "Qué es «Pasos máximos»" }));
    expect(screen.getByRole("dialog", { name: "Pasos máximos" }).textContent).toBe("Cuántas acciones puede hacer.");
  });

  it("con `blocks`, cada fila es un bloque suelto: sin líneas ni borde del grupo", () => {
    const { container } = render(
      <GroupStyleContext.Provider value="flat">
        <Group blocks label="Equipo">
          <Row title="Arquitecto" />
        </Group>
      </GroupStyleContext.Provider>,
    );
    const rows = container.querySelector(".deck-rows") as HTMLElement;
    expect(rows).not.toBeNull();
    expect(rows.className).not.toContain("divide-y");
    expect(rows.className).not.toContain("border");
  });
});
