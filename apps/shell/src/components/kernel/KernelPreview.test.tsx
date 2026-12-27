// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { KernelPreview } from "./KernelPreview";
import type { KernelContent, KernelModule } from "../../app/kernel/types";

const CONTENT: KernelContent = {
  sections: [
    {
      title: "Identidad y operador",
      facts: [{ key: "daimon.author.name", value: "Lucas Mella", is: "quien creó Daimon" }],
    },
    { title: "Las cinco reglas duras", facts: [{ key: "daimon.rule1", value: "verificar el artefacto", is: "la regla 1" }] },
  ],
  pointers: [
    { id: "uv", description: "gestor de paquetes de Python" },
    { id: "idott", description: "el localizador Bluetooth" },
  ],
};

const MODULES: KernelModule[] = [
  { id: "uv", name: "uv", domain: "uv", role: "module", keywords: [], status: "available", enabled: true,
    sizeBytes: 0, corpusTokens: null, modelName: null, artifactName: null },
];

afterEach(() => cleanup());

describe("KernelPreview: lo que Daimon sabe siempre", () => {
  // Lucas, 14/12: dos tarjetas grandes, cifra arriba y el detalle cerrado abajo.
  it("son dos tarjetas, Estado y Lo que sabe, con el detalle cerrado hasta que se pide", () => {
    render(<KernelPreview content={CONTENT} modules={MODULES} tokens={1234} online engine={<p>datos del motor</p>} />);
    expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual(["Estado", "Lo que sabe"]);
    const sabe = screen.getByRole("region", { name: "Lo que sabe" });
    expect(sabe.textContent).toContain("2 hechos");
    expect(sabe.textContent).toContain("1 módulos activos");
    const detalles = [...document.querySelectorAll("details[data-kernel-detail]")];
    expect(detalles.length).toBeGreaterThan(0);
    expect(detalles.every((d) => !(d as HTMLDetailsElement).open)).toBe(true);
  });

  it("«Lo que sabe» resume cuánto sabe y muestra cada sección con sus hechos", () => {
    render(<KernelPreview content={CONTENT} modules={MODULES} tokens={2954} online />);

    const always = screen.getByRole("region", { name: "Lo que sabe" });
    expect(always.textContent).toContain("2 hechos");
    expect(always.textContent).toContain("tokens");
    fireEvent.click(within(always).getByText("Identidad y operador"));
    expect(within(always).getByText("Lucas Mella")).toBeTruthy();
    expect(within(always).getByText("quien creó Daimon")).toBeTruthy();
  });

  // Lo confuso era que nada decía cuál módulo va siempre y cuál sólo cuando hace falta (23/11).
  it("los módulos fijos van aparte de los que entran a pedido, también los que el kernel no nombra", () => {
    const tauri: KernelModule = { ...MODULES[0]!, id: "tauri", name: "tauri", domain: "tauri", status: "missing" };
    const browser: KernelModule = { ...MODULES[0]!, id: "toolcalling_browser", name: "x", domain: "x" };
    render(<KernelPreview content={CONTENT} modules={[...MODULES, tauri, browser]} tokens={null} online />);

    const fixed = within(screen.getByRole("region", { name: "Lo que sabe" })).getByRole("list", { name: "Módulos que van siempre" });
    // Los de herramientas se nombran como los entiende cualquiera; el nombre técnico queda en el `title`.
    expect(within(fixed).getByText("navegador").closest("li")?.getAttribute("title")).toContain("toolcalling_browser");
    expect(within(fixed).getByText("uv")).toBeTruthy();
    expect(within(fixed).queryByText("tauri")).toBeNull();

    const onDemand = screen.getByRole("region", { name: "Lo que sabe" });
    expect(within(onDemand).getByText("Módulos a pedido").closest("summary")?.textContent).toBe("Módulos a pedido1");
    const list = within(onDemand).getByRole("list", { name: "Módulos a pedido" });
    // «texto» es lo común: no se repite en cada uno, queda en el `title` (19/11).
    expect(within(list).getByText("tauri").closest("li")?.textContent).toBe("tauri");
    expect(within(list).getByText("tauri").closest("li")?.getAttribute("title")).toContain("texto");
    expect(within(list).getByText("idott").closest("li")?.textContent).toContain("no instalado");
    expect(within(list).queryByText("uv")).toBeNull();
  });

  // «los módulos que sean badges con los íconos», repartidos en columnas iguales.
  it("cada módulo es una etiqueta con su ícono, en una rejilla de columnas iguales", () => {
    const tauri: KernelModule = { ...MODULES[0]!, id: "tauri", name: "tauri", domain: "tauri", status: "missing" };
    render(<KernelPreview content={CONTENT} modules={[...MODULES, tauri]} tokens={null} online />);

    const list = screen.getByRole("list", { name: "Módulos a pedido" });
    expect(list.className).toContain("grid");
    expect(list.className).toContain("auto-rows-fr");
    for (const badge of within(list).getAllByRole("listitem")) {
      expect(badge.querySelector("svg"), badge.textContent ?? "").toBeTruthy();
      expect(badge.className).toContain("border");
    }
    // El estado va en el color del ícono: verde el que va siempre, ámbar el que falta instalar.
    expect(within(list).getByText("idott").closest("li")?.querySelector("svg")?.getAttribute("class")).toContain("amber");
    const fixed = screen.getByRole("list", { name: "Módulos que van siempre" });
    expect(within(fixed).getByText("uv").closest("li")?.querySelector("svg")?.getAttribute("class")).toContain("emerald");
  });

  it("cada panel explica qué es en un cartelito al tocar su signo de pregunta, no con texto fijo", () => {
    render(<KernelPreview content={CONTENT} modules={MODULES} tokens={null} online />);

    expect(screen.queryByText(/sólo cuando tu pregunta lo toca/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Qué es «Lo que sabe»" }));
    expect(screen.getByRole("dialog", { name: "Lo que sabe" }).textContent).toContain("sólo cuando tu pregunta lo toca");
  });

  it("«Estado» dice si el kernel funciona y trae los datos del motor; ya no hay botón de prueba", () => {
    render(<KernelPreview content={CONTENT} modules={MODULES} tokens={null} online engine={<p>datos del motor</p>} />);
    const estado = screen.getByRole("region", { name: "Estado" });
    expect(within(estado).getByText("Funcionando")).toBeTruthy();
    expect(estado.querySelector("[data-kernel-status]")?.getAttribute("data-kernel-status")).toBe("ok");
    expect(within(estado).getByText("datos del motor")).toBeTruthy();
    // 24/11: el botón «Probar» se fue (no era práctico y corregía por coincidencia literal).
    expect(screen.queryByRole("button", { name: /Probar/ })).toBeNull();
  });

  it("con el motor caído lo dice en rojo, sin dar el kernel por bueno", () => {
    render(<KernelPreview content={CONTENT} modules={MODULES} tokens={null} online={false} />);
    const estado = screen.getByRole("region", { name: "Estado" });
    expect(within(estado).getByText("Motor sin conexión")).toBeTruthy();
    expect(estado.querySelector("[data-kernel-status]")?.getAttribute("data-kernel-status")).toBe("fail");
  });

  it("sin contenido (host viejo) no inventa nada", () => {
    render(<KernelPreview content={null} modules={MODULES} tokens={null} online />);
    expect(screen.getByText(/no manda lo que sabe el kernel/)).toBeTruthy();
  });
});
