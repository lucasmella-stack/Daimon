// @vitest-environment jsdom
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ComposerShell } from "./ComposerShell";

/**
 * Mismo criterio que ChatComposer.test.tsx: nada borroneado ni con degradado
 * propio en la caja. A diferencia de ChatComposer (donde la capa decorativa
 * colgaba de un div hermano del form), acá el `<form>` de ComposerShell ES
 * la raíz que devuelve el componente — no hay "afuera del form" posible —
 * así que el chequeo recorre todo el árbol que renderiza: si alguien le
 * agrega una capa decorativa a ComposerShell (una clase `blur-*` o un
 * `style.background` con `gradient`), este test tiene que fallar.
 */

afterEach(() => cleanup());

const noop = () => {};

describe("ComposerShell", () => {
  it("Enter sin shift envía: llama a onSubmit", () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    render(
      <ComposerShell
        draft="hola"
        onDraftChange={noop}
        onSubmit={onSubmit}
        placeholder="Escribe..."
      />,
    );

    const textarea = screen.getByPlaceholderText("Escribe...");
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("Shift+Enter no envía", () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    render(
      <ComposerShell
        draft="hola"
        onDraftChange={noop}
        onSubmit={onSubmit}
        placeholder="Escribe..."
      />,
    );

    const textarea = screen.getByPlaceholderText("Escribe...");
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("renderiza lo que llega por above, leading y actions", () => {
    render(
      <ComposerShell
        draft=""
        onDraftChange={noop}
        onSubmit={noop}
        placeholder="Escribe..."
        above={<span>arriba</span>}
        leading={<span>menu</span>}
        actions={<span>enviar</span>}
      />,
    );

    expect(screen.getByText("arriba").textContent).toBe("arriba");
    expect(screen.getByText("menu").textContent).toBe("menu");
    expect(screen.getByText("enviar").textContent).toBe("enviar");
  });

  it("no pinta ninguna capa borroneada ni degradada propia", () => {
    const { container } = render(
      <ComposerShell
        draft=""
        onDraftChange={noop}
        onSubmit={noop}
        placeholder="Escribe..."
        above={<span>arriba</span>}
        leading={<span>menu</span>}
        actions={<span>enviar</span>}
      />,
    );

    const todos = [...container.querySelectorAll<HTMLElement>("*")];

    const borroneadas = todos.filter((el) =>
      typeof el.className === "string" && el.className.includes("blur-"),
    );
    expect(borroneadas).toHaveLength(0);

    const conGradiente = todos.filter((el) =>
      el.style.background.includes("gradient"),
    );
    expect(conGradiente).toHaveLength(0);
  });

  it("disabled deshabilita el textarea", () => {
    render(
      <ComposerShell
        draft=""
        onDraftChange={noop}
        onSubmit={noop}
        placeholder="Escribe..."
        disabled
      />,
    );

    const textarea = screen.getByPlaceholderText("Escribe...") as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(true);
  });

  it("textareaRef apunta al textarea real (el editor lo enfoca al insertar @ o /)", () => {
    const ref = createRef<HTMLTextAreaElement>();
    render(
      <ComposerShell
        draft=""
        onDraftChange={noop}
        onSubmit={noop}
        placeholder="Escribe..."
        textareaRef={ref}
      />,
    );

    const textarea = screen.getByPlaceholderText("Escribe...");
    expect(ref.current).toBe(textarea);

    ref.current?.focus();
    expect(document.activeElement).toBe(textarea);
  });
});

describe("ComposerShell: el texto se ve entero", () => {
  const props = { onDraftChange: () => {}, onSubmit: () => {}, placeholder: "Escribí" };

  it("el textarea crece hasta mostrar todo el mensaje", () => {
    const alto = vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockReturnValue(144);
    render(<ComposerShell {...props} draft={"una línea\notra\ny otra"} />);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").style.height).toBe("144px");
    alto.mockRestore();
  });

  it("al crecer ya no tiene el tope que escondía el final del mensaje", () => {
    render(<ComposerShell {...props} draft="hola" />);
    const clases = screen.getByRole("textbox").className;
    expect(clases).not.toContain("max-h-24");
    expect(clases).not.toContain("overflow-hidden");
  });

  it("con texto en camino muestra tres puntos, sin meterlos en el mensaje", () => {
    const { container } = render(<ComposerShell {...props} draft="Necesito" pending />);
    const puntos = container.querySelector("[data-dictation-dots]")!;
    expect(puntos.textContent).toBe("Necesito ");
    expect(puntos.querySelectorAll("[data-dictation-dot]")).toHaveLength(3);
    // Se distinguen: el color pleno del texto, no el apagado.
    expect(puntos.querySelector("[data-dictation-dot]")!.className).toContain("bg-ink");
    expect(puntos.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Necesito");
  });

  it("si los puntos caen en otra línea, el input crece para mostrarlos", () => {
    const texto = vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockReturnValue(32);
    const capa = vi.spyOn(HTMLDivElement.prototype, "scrollHeight", "get").mockReturnValue(56);
    render(<ComposerShell {...props} draft="una línea justa" pending />);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").style.height).toBe("56px");
    texto.mockRestore();
    capa.mockRestore();
  });

  it("con texto en camino no se superpone la indicación vacía", () => {
    render(<ComposerShell {...props} draft="" pending />);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").placeholder).toBe("");
  });

  it("sin texto en camino no hay puntos", () => {
    const { container } = render(<ComposerShell {...props} draft="Necesito" />);
    expect(container.querySelector("[data-dictation-dots]")).toBeNull();
  });
});

// «que siempre el input quede de una sola línea por más que el mensaje sea largo».
describe("ComposerShell en una fila (el Editor): un solo renglón siempre", () => {
  const props = { onDraftChange: () => {}, onSubmit: () => {}, placeholder: "Planeá", inline: true };

  it("no crece con un mensaje largo ni con renglones, y el texto sigue entero", () => {
    const alto = vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockReturnValue(144);
    const largo = `${"palabra ".repeat(80)}\notro renglón`;
    render(<ComposerShell {...props} draft={largo} />);
    const input = screen.getByRole<HTMLTextAreaElement>("textbox");
    expect(input.style.height).toBe("");
    expect(input.className).toMatch(/\bh-6\b/);
    expect(input.className).toMatch(/(^| )whitespace-pre( |$)/);
    expect(input.value).toBe(largo);
    alto.mockRestore();
  });

  it("escribiendo al final se ve lo último; con el cursor en el medio no salta", () => {
    const ancho = vi.spyOn(HTMLTextAreaElement.prototype, "scrollWidth", "get").mockReturnValue(900);
    const { rerender } = render(<ComposerShell {...props} draft="uno dos" />);
    const input = screen.getByRole<HTMLTextAreaElement>("textbox");
    input.focus();
    input.setSelectionRange(3, 3);
    rerender(<ComposerShell {...props} draft="uno dos" pending={false} disabled={false} ariaLabel="a" />);
    expect(input.scrollLeft).toBe(0);
    rerender(<ComposerShell {...props} draft="uno dos tres" />);
    input.setSelectionRange(12, 12);
    rerender(<ComposerShell {...props} draft="uno dos tres cuatro" />);
    expect(input.scrollLeft).toBe(900);
    ancho.mockRestore();
  });

  it("dictando se ve el final de lo dicho, con los puntos en el mismo renglón", () => {
    const ancho = vi.spyOn(HTMLTextAreaElement.prototype, "scrollWidth", "get").mockReturnValue(900);
    const { container } = render(<ComposerShell {...props} draft={"palabra ".repeat(40)} pending />);
    expect(screen.getByRole("textbox").scrollLeft).toBe(900);
    expect(container.querySelector("[data-dictation-dots]")!.scrollLeft).toBe(900);
    ancho.mockRestore();
  });
});
