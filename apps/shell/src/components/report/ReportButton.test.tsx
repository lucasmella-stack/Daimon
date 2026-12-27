// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { REPORT_ENDPOINT, REPORT_REPO } from "@daimon/core";

import { ReportButton } from "./ReportButton";

const openWebLink = vi.hoisted(() => vi.fn());
vi.mock("../../app/externalBrowser", () => ({ openWebLink }));

const fetchMock = vi.fn();
beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  openWebLink.mockReset();
});

function write(text: string) {
  render(<ReportButton />);
  fireEvent.click(screen.getByRole("button", { name: "Contar un problema" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Qué pasó" }), { target: { value: text } });
}
const send = () => fireEvent.click(screen.getByRole("button", { name: "Mandar" }));

describe("la llavecita", () => {
  it("manda lo escrito y agradece con el enlace", async () => {
    const url = `https://github.com/${REPORT_REPO}/issues/3`;
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true, url })));
    write("La voz se corta al final de la frase");
    send();

    expect(await screen.findByRole("status")).toBeTruthy();
    expect(fetchMock.mock.calls[0]![0]).toBe(REPORT_ENDPOINT);
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toMatchObject({ kind: "falla", app: "escritorio" });
    fireEvent.click(screen.getByRole("button", { name: "Verlo" }));
    expect(openWebLink).toHaveBeenCalledWith(url);
  });

  it("qué se publica y cómo sale lo tapado están en el «?», no escritos en el cuadro", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true })));
    write("No anda el correo de ana@correo.com");
    expect(screen.queryByText(/GitHub|Tapamos/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Qué es «Contanos qué pasó»" }));
    expect(screen.getByText(/Queda público en GitHub.*Sale así: «No anda el correo de \[correo\]»/)).toBeTruthy();
    send();
    await screen.findByRole("status");
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).text).toBe("No anda el correo de [correo]");
  });

  it("si no sale, lo escrito queda y se puede abrir en GitHub", async () => {
    fetchMock.mockRejectedValue(new TypeError("sin red"));
    write("La voz se corta al final de la frase");
    send();

    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("No hay conexión"));
    expect((screen.getByRole("textbox", { name: "Qué pasó" }) as HTMLTextAreaElement).value).toContain("La voz se corta");
    fireEvent.click(screen.getByRole("button", { name: "Abrirlo en GitHub" }));
    expect(openWebLink.mock.calls[0]![0]).toContain(`https://github.com/${REPORT_REPO}/issues/new?`);
  });

  it("al volver a abrirla no queda el error de la vez anterior, y lo escrito sí", async () => {
    fetchMock.mockRejectedValue(new TypeError("sin red"));
    write("La voz se corta al final de la frase");
    send();
    await screen.findByRole("alert");
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Contar un problema" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByRole("textbox", { name: "Qué pasó" }) as HTMLTextAreaElement).value).toContain("La voz se corta");
  });

  it("con dos letras no deja mandar", () => {
    write("no");
    expect((screen.getByRole("button", { name: "Mandar" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
