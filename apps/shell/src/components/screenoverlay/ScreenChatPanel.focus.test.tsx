// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ScreenChatPanel } from "./ScreenChatPanel";

afterEach(cleanup);

const panel = () =>
  render(<ScreenChatPanel draft="" answer={null} waiting={false} dictating={false} onDraftChange={() => {}} onSubmit={() => {}} onDictate={() => {}} />);
const input = () => screen.getByPlaceholderText("Escribile a Daimon…");

// Pedido de Lucas (9/10/2026): al tocar Alt+X, el cursor ya tiene que estar en la caja. Con la
// caja ya abierta el campo no se vuelve a montar, así que `autoFocus` no alcanza.
describe("ScreenChatPanel: el cursor queda en la caja", () => {
  it("al abrirse", () => {
    panel();
    expect(document.activeElement).toBe(input());
  });

  it("cuando vuelven a pedir escribirle con la caja ya abierta", () => {
    panel();
    act(() => input().blur());
    expect(document.activeElement).not.toBe(input());

    act(() => { window.dispatchEvent(new CustomEvent("daimon-screen-write")); });

    expect(document.activeElement).toBe(input());
  });

  it("cuando la ventana recibe el teclado", () => {
    panel();
    act(() => input().blur());

    act(() => { window.dispatchEvent(new Event("focus")); });

    expect(document.activeElement).toBe(input());
  });
});

// Pedido de Lucas (9/10/2026): con la caja abierta, poder marcar algo de la pantalla para
// preguntarle sin cerrar la caja ni ir al atajo. El mismo dedo del botón de señalar.
describe("ScreenChatPanel: señalar desde la caja", () => {
  it("al lado del micrófono hay un botón para marcar algo de la pantalla", () => {
    const onPoint = vi.fn();
    render(
      <ScreenChatPanel draft="" answer={null} waiting={false} dictating={false} onDraftChange={() => {}} onSubmit={() => {}} onDictate={() => {}} onPoint={onPoint} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Marcar algo de la pantalla" }));

    expect(onPoint).toHaveBeenCalledTimes(1);
  });

  it("sigue ahí con algo ya escrito: se puede marcar en medio de una pregunta", () => {
    render(
      <ScreenChatPanel draft="¿qué es esto?" answer={null} waiting={false} dictating={false} onDraftChange={() => {}} onSubmit={() => {}} onDictate={() => {}} onPoint={() => {}} />,
    );

    expect(screen.getByRole("button", { name: "Marcar algo de la pantalla" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Enviar a Daimon" })).toBeTruthy();
  });

  it("marcar no manda el formulario", () => {
    const onSubmit = vi.fn();
    render(
      <ScreenChatPanel draft="hola" answer={null} waiting={false} dictating={false} onDraftChange={() => {}} onSubmit={onSubmit} onDictate={() => {}} onPoint={() => {}} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Marcar algo de la pantalla" }));

    expect(onSubmit).not.toHaveBeenCalled();
  });
});
