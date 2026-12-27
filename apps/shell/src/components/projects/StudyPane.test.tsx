// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("../../app/projectsApi", () => ({ studyProjectSource: vi.fn() }));

import { studyProjectSource, type ProjectSource } from "../../app/projectsApi";
import { StudyPane } from "./StudyPane";

const SOURCES = [
  { id: "s1", original_name: "aurora.txt", media_type: "text/plain", size_bytes: 9, status: "indexed", created_at: "" },
  { id: "s2", original_name: "boreal.pdf", media_type: "application/pdf", size_bytes: 9, status: "indexed", created_at: "" },
] as ProjectSource[];

/** Elige en el `+` del cuadro, como en el chat. */
function pick(name: string) {
  fireEvent.click(screen.getByRole("button", { name: "Qué armar y de qué documento" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: new RegExp(name) }));
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("StudyPane: resumen, esquema y cuestionario de un documento", () => {
  it("arma un resumen del documento elegido con el modelo elegido", async () => {
    vi.mocked(studyProjectSource).mockResolvedValue({
      kind: "summary",
      document: "aurora.txt",
      truncated: true,
      artifact: { title: "Manual Aurora", summary: "Se revisa cada 37 días.", key_points: ["Jefa: Ingrid"] },
    });
    render(<StudyPane projectId="p1" sources={SOURCES} model="deepseek-flash" />);
    fireEvent.click(screen.getByRole("button", { name: /Armar/ }));

    expect(await screen.findByRole("heading", { name: "Manual Aurora" })).toBeTruthy();
    expect(studyProjectSource).toHaveBeenCalledWith("p1", "summary", "s1", "deepseek-flash", undefined);
    expect(screen.getByText("Jefa: Ingrid")).toBeTruthy();
    // Si el documento no entró entero, se dice.
    expect(screen.getByText(/se leyó el principio del documento/)).toBeTruthy();
  });

  it("el esquema se ve anidado", async () => {
    vi.mocked(studyProjectSource).mockResolvedValue({
      kind: "outline",
      document: "boreal.pdf",
      truncated: false,
      artifact: { title: "Bitácora", sections: [{ title: "Bomba", children: [{ title: "K-914", children: [] }] }] },
    });
    render(<StudyPane projectId="p1" sources={SOURCES} />);
    pick("Esquema");
    pick("boreal.pdf");
    expect(screen.getByRole("textbox", { name: "En qué enfocar el material" }).getAttribute("placeholder")).toBe(
      "Esquema de boreal.pdf · ¿algo en especial?",
    );
    fireEvent.click(screen.getByRole("button", { name: /Armar/ }));

    const inner = await screen.findByText("K-914");
    expect(inner.closest("li")?.parentElement?.closest("li")?.textContent).toContain("Bomba");
    expect(studyProjectSource).toHaveBeenCalledWith("p1", "outline", "s2", undefined, undefined);
  });

  it("en el cuestionario, elegir una opción dice si era la correcta y por qué", async () => {
    vi.mocked(studyProjectSource).mockResolvedValue({
      kind: "quiz",
      document: "aurora.txt",
      truncated: false,
      artifact: {
        questions: [{ question: "¿Cada cuántos días?", options: ["7", "37", "53", "90"], answer: 1, explanation: "Lo dice el manual." }],
      },
    });
    render(<StudyPane projectId="p1" sources={SOURCES} />);
    pick("Cuestionario");
    fireEvent.click(screen.getByRole("button", { name: /Armar/ }));

    const group = await screen.findByRole("radiogroup", { name: "Pregunta 1" });
    expect(screen.queryByText("Lo dice el manual.")).toBeNull();
    fireEvent.click(within(group).getByRole("radio", { name: "53" }));
    expect(within(group).getByRole("radio", { name: "53" }).getAttribute("data-verdict")).toBe("wrong");
    expect(within(group).getByRole("radio", { name: "37" }).getAttribute("data-verdict")).toBe("right");
    expect(screen.getByText("Lo dice el manual.")).toBeTruthy();
  });

  it("lo escrito en el cuadro va como foco y Enter arma, como en el chat", async () => {
    vi.mocked(studyProjectSource).mockResolvedValue({
      kind: "summary",
      document: "aurora.txt",
      truncated: false,
      artifact: { title: "Sólo mantenimiento", summary: "…", key_points: [] },
    });
    render(<StudyPane projectId="p1" sources={SOURCES} />);
    const box = screen.getByRole("textbox", { name: "En qué enfocar el material" });
    fireEvent.change(box, { target: { value: "  el mantenimiento " } });
    fireEvent.keyDown(box, { key: "Enter" });

    expect(await screen.findByRole("heading", { name: "Sólo mantenimiento" })).toBeTruthy();
    expect(studyProjectSource).toHaveBeenCalledWith("p1", "summary", "s1", undefined, "el mantenimiento");
    expect((box as HTMLTextAreaElement).value).toBe("");
  });

  it("el + va en la fila de abajo, con el enviar, como en el chat", () => {
    render(<StudyPane projectId="p1" sources={SOURCES} />);
    const plus = screen.getByRole("button", { name: "Qué armar y de qué documento" });
    const send = screen.getByRole("button", { name: "Armar" });
    // ComposerShell ordena por `order-*`: el texto es `order-1`; el + y el enviar van después, en la misma fila.
    expect(plus.closest(".order-2")).toBeTruthy();
    const actions = send.closest(".order-3");
    expect(actions?.className).not.toContain("w-full");
  });

  it("si el host no puede, dice por qué", async () => {
    vi.mocked(studyProjectSource).mockRejectedValue(new Error("el modelo no respetó la forma (questions.0.answer: …)"));
    render(<StudyPane projectId="p1" sources={SOURCES} />);
    fireEvent.click(screen.getByRole("button", { name: /Armar/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("no respetó la forma");
  });

  it("lo que se armaba en otro proyecto no cae en el que se abrió después", async () => {
    let finish: (value: Awaited<ReturnType<typeof studyProjectSource>>) => void = () => {};
    vi.mocked(studyProjectSource).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { rerender } = render(<StudyPane projectId="p1" sources={SOURCES} />);
    fireEvent.click(screen.getByRole("button", { name: /Armar/ }));
    await screen.findByRole("status");
    rerender(<StudyPane projectId="p2" sources={SOURCES} />);
    expect(screen.queryByRole("status")).toBeNull();
    await act(async () => {
      finish({ kind: "summary", document: "aurora.txt", truncated: false, artifact: { title: "De p1", summary: "x", key_points: ["a"] } });
    });
    expect(screen.queryByText("De p1")).toBeNull();
    expect((screen.getByRole("button", { name: /Armar/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("ir a otro proyecto y volver no deja que lo viejo pise lo que se está armando", async () => {
    const finishes: Array<(value: Awaited<ReturnType<typeof studyProjectSource>>) => void> = [];
    vi.mocked(studyProjectSource).mockImplementation(() => new Promise((resolve) => finishes.push(resolve)));
    const { rerender } = render(<StudyPane projectId="p1" sources={SOURCES} />);
    fireEvent.click(screen.getByRole("button", { name: /Armar/ }));
    await screen.findByRole("status");
    rerender(<StudyPane projectId="p2" sources={SOURCES} />);
    rerender(<StudyPane projectId="p1" sources={SOURCES} />);
    fireEvent.click(screen.getByRole("button", { name: /Armar/ }));
    await screen.findByRole("status");
    expect(finishes).toHaveLength(2);
    await act(async () => {
      finishes[0]?.({ kind: "summary", document: "aurora.txt", truncated: false, artifact: { title: "Viejo", summary: "x", key_points: ["a"] } });
    });
    expect(screen.queryByText("Viejo")).toBeNull();
    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("mientras arma, dice lo que pidió aunque se cambie el tipo en el +", async () => {
    vi.mocked(studyProjectSource).mockReturnValue(new Promise(() => {}));
    render(<StudyPane projectId="p1" sources={SOURCES} />);
    fireEvent.click(screen.getByRole("button", { name: /Armar/ }));
    await screen.findByRole("status");
    pick("Cuestionario");
    expect(screen.getByRole("status").textContent).toContain("Armando resumen");
  });

  it("sin documentos no deja armar", () => {
    render(<StudyPane projectId="p1" sources={[]} />);
    expect((screen.getByRole("button", { name: /Armar/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});
