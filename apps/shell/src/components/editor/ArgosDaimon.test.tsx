// @vitest-environment jsdom
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NO_REPLY } from "../../hooks/useArgosDaimonChat";
import { ArgosDaimon, type ArgosDaimonLink } from "./ArgosDaimon";

vi.mock("../bubble/CrtMonitor", () => ({ CrtMonitor: ({ state }: { state: string }) => <i data-testid="monitor" data-state={state} /> }));

const rect = { x: 0, y: 0, w: 60, h: 47 };
const base = (): ArgosDaimonLink => ({ out: false, streaming: "", onSend: vi.fn(async () => "Hola"), onToggleOut: vi.fn(), asking: [], onGo: vi.fn() });
function Board(props: Partial<ArgosDaimonLink>) {
  const [open, setOpen] = useState(false);
  return <ArgosDaimon place={{ node: rect, block: open ? rect : null }} link={{ ...base(), ...props }} open={open && !props.out} onOpenChange={setOpen} />;
}
const node = () => document.querySelector<HTMLElement>("[data-argos-daimon]")!;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const write = async (text: string) => {
  fireEvent.change(screen.getByPlaceholderText("Escribile a Daimon…"), { target: { value: text } });
  await act(async () => {
    fireEvent.click(button("Enviar a Daimon"));
  });
};
const openBox = () => {
  fireEvent.click(node());
  fireEvent.click(button("Escribirle a Daimon"));
};
/** La respuesta completa va en la región para lectores de pantalla; el tipeo es sólo visual. */
const said = (text: string) => screen.queryAllByText(text).length > 0;

// jsdom no deja capturar un puntero inventado.
Element.prototype.setPointerCapture = () => {};

afterEach(cleanup);

describe("el nodo de Daimon", () => {
  it("se abre como la bola: el monitor solo, y la caja al tocarlo", () => {
    render(<Board />);
    expect(screen.queryByTestId("monitor")).toBeNull();
    fireEvent.click(node());
    expect(screen.getByTestId("monitor")).toBeTruthy();
    expect(screen.queryByPlaceholderText("Escribile a Daimon…")).toBeNull();
    fireEvent.click(button("Escribirle a Daimon"));
    expect(screen.getByPlaceholderText("Escribile a Daimon…")).toBeTruthy();
    fireEvent.keyDown(screen.getByPlaceholderText("Escribile a Daimon…"), { key: "Escape" });
    expect(screen.queryByTestId("monitor")).toBeNull();
  });

  it("manda lo escrito, piensa y muestra lo que va llegando y la respuesta", async () => {
    let answer!: (text: string) => void;
    const onSend = vi.fn(() => new Promise<string>((resolve) => (answer = resolve)));
    const { rerender } = render(<Board onSend={onSend} />);
    openBox();
    await write(" ¿qué hora es? ");
    expect(onSend).toHaveBeenCalledWith("¿qué hora es?");
    expect(screen.getByTestId("monitor").dataset.state).toBe("thinking");
    rerender(<Board onSend={onSend} streaming="Son las" />);
    expect(said("Son las")).toBe(true);
    await act(async () => answer("Son las tres."));
    expect(said("Son las tres.")).toBe(true);
  });

  it("si no contesta lo dice, y no muestra la respuesta de otra pregunta de la Charla", async () => {
    render(<Board onSend={async () => { throw new Error("sin red"); }} streaming="De otra charla" />);
    openBox();
    expect(said("De otra charla")).toBe(false);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await write("hola");
    expect(said(NO_REPLY)).toBe(true);
  });

  it("la respuesta de una pregunta cortada no pisa a la nueva", async () => {
    const replies: ((text: string) => void)[] = [];
    render(<Board onSend={() => new Promise((resolve) => replies.push(resolve))} />);
    openBox();
    await write("una");
    await write("dos");
    await act(async () => replies[0]!(""));
    expect(said(NO_REPLY)).toBe(false);
    await act(async () => replies[1]!("La segunda"));
    expect(said("La segunda")).toBe(true);
  });

  it("se desprende con su tecla o tirando lejos; un tirón corto no hace nada", () => {
    const onToggleOut = vi.fn();
    render(<Board onToggleOut={onToggleOut} />);
    fireEvent.click(node());
    const monitor = button("Escribirle a Daimon");
    const pull = (dx: number) => {
      fireEvent.pointerDown(monitor, { button: 0, clientX: 100, clientY: 100 });
      fireEvent.pointerMove(monitor, { clientX: 100 + dx, clientY: 100 });
      fireEvent.pointerUp(monitor, { clientX: 100 + dx, clientY: 100 });
      fireEvent.click(monitor);
    };
    pull(-40);
    expect(onToggleOut).not.toHaveBeenCalled();
    expect(screen.queryByPlaceholderText("Escribile a Daimon…")).toBeNull();
    pull(-120);
    expect(onToggleOut).toHaveBeenCalledTimes(1);
    fireEvent.click(button("Desprender a Daimon"));
    expect(onToggleOut).toHaveBeenCalledTimes(2);
  });

  it("suelto, el nodo queda vacío y tocarlo lo trae", () => {
    const onToggleOut = vi.fn();
    render(<Board out onToggleOut={onToggleOut} />);
    expect(node().querySelector("svg")).toBeNull();
    fireEvent.click(button("Traer a Daimon de vuelta"));
    expect(onToggleOut).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("monitor")).toBeNull();
  });

  it("si otra sesión espera un permiso, late, dice cuál y lleva", async () => {
    const onGo = vi.fn();
    render(<Board asking={[{ id: "s2", title: "Pagos" }]} onGo={onGo} />);
    expect(node().className).toContain("argos-asks");
    expect(node().textContent).toBe("1");
    vi.useFakeTimers();
    try {
      fireEvent.click(node());
      expect(said("«Pagos» espera tu permiso.")).toBe(true);
      for (let i = 0; i < 80; i++) act(() => void vi.advanceTimersByTime(100));
      fireEvent.click(button("Ir a verla"));
    } finally {
      vi.useRealTimers();
    }
    expect(onGo).toHaveBeenCalledWith("s2");
    expect(screen.queryByTestId("monitor")).toBeNull();
  });

  it("volver a la ventana no le saca el cursor a lo que estabas escribiendo", () => {
    render(<><textarea aria-label="otra" /><Board /></>);
    openBox();
    const other = screen.getByLabelText("otra");
    other.focus();
    fireEvent(window, new Event("focus"));
    expect(document.activeElement).toBe(other);
  });
});
