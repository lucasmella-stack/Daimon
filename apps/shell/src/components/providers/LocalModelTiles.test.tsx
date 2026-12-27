// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import type { CatalogModel, ModelCatalog, ModelSwitch } from "../../app/modelCatalogApi";

const api = vi.hoisted(() => ({
  getModelCatalog: vi.fn(),
  startModelDownload: vi.fn(),
  pauseModelDownload: vi.fn(),
  cancelModelDownload: vi.fn(),
  useModel: vi.fn(),
}));
vi.mock("../../app/modelCatalogApi", () => api);

import { LocalModelTiles } from "./LocalModelTiles";

const model = (id: string, name: string, extra: Partial<CatalogModel>): CatalogModel => ({
  id, name, does: "Conversa.", disk_gb: 6.3, vram_gb: 2, ram_gb: 8, license: "Apache-2.0", basis: "medido", note: "",
  parts: [], active: false, usable: false,
  installed: false, downloadable: true, download: null, fit: "entra", runs_on: "placa", reason: "Corre en la placa.", ...extra,
});

const catalog = (models: CatalogModel[], recommended: string | null, change: ModelSwitch | null = null): ModelCatalog => ({
  hardware: { gpu: null, vram_gb: 0, ram_gb: 16, free_disk_gb: 40.5 },
  recommended,
  switch: change,
  models,
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("LocalModelTiles: qué modelos entran en esta máquina", () => {
  it("cada modelo dice si entra, y el motivo va en su signo de pregunta", async () => {
    api.getModelCatalog.mockResolvedValue(
      catalog(
        [
          model("daimon-o", "Daimon-O", { fit: "no entra", runs_on: null, reason: "El modelo de código pide una placa con 4 GB; no se detectó ninguna." }),
          model("gemma-4-e4b", "Gemma 4 E4B", { fit: "entra justo", runs_on: "procesador", reason: "Corre por el procesador, más lento." }),
        ],
        "gemma-4-e4b",
      ),
    );
    render(<LocalModelTiles />);

    const list = await screen.findByRole("list", { name: "Modelos locales" });
    const entero = within(list).getByText("Daimon-O").closest("li") as HTMLElement;
    expect(entero.dataset.fit).toBe("no entra");
    expect(entero.textContent).toContain("no entra");
    // El que corre y todavía no está bajado se marca como el recomendado.
    expect((within(list).getByText("Gemma 4 E4B").closest("li") as HTMLElement).textContent).toContain("entra justo · recomendado");

    fireEvent.click(screen.getByRole("button", { name: "Qué es «Daimon-O»" }));
    expect(screen.getByRole("dialog", { name: "Daimon-O" }).textContent).toContain("no se detectó ninguna");
  });

  it("el título explica con qué equipo se calculó", async () => {
    api.getModelCatalog.mockResolvedValue(catalog([model("qwen3-1.7b", "Qwen3 1.7B", { installed: true })], "qwen3-1.7b"));
    render(<LocalModelTiles />);

    fireEvent.click(await screen.findByRole("button", { name: "Qué es «Modelos locales»" }));
    const help = screen.getByRole("dialog", { name: "Modelos locales" }).textContent ?? "";
    expect(help).toContain("sin placa detectada");
    expect(help).toContain("16 GB de RAM");
    expect(screen.getByText(/entra · instalado/)).toBeTruthy();
  });

  it("si no entra ninguno, lo dice; y con un host que no tiene catálogo no dibuja nada", async () => {
    api.getModelCatalog.mockResolvedValue(catalog([model("daimon-o", "Daimon-O", { fit: "no entra", runs_on: null })], null));
    const first = render(<LocalModelTiles />);
    expect(await screen.findByText(/Ningún modelo local entra/)).toBeTruthy();
    first.unmount();

    api.getModelCatalog.mockRejectedValue(new Error("404"));
    const { container } = render(<LocalModelTiles />);
    await waitFor(() => expect(api.getModelCatalog).toHaveBeenCalledTimes(2));
    expect(container.textContent).toBe("");
  });

  it("«Descargar» arranca la descarga y la cajita muestra la barra, con pausa y cancelar", async () => {
    const quieto = catalog([model("qwen3-1.7b", "Qwen3 1.7B", {})], "qwen3-1.7b");
    const bajando = catalog(
      [model("qwen3-1.7b", "Qwen3 1.7B", { download: { status: "running", total_bytes: 1000, done_bytes: 420, progress: 0.42, current_file: "a.gguf", error: null } })],
      "qwen3-1.7b",
    );
    api.getModelCatalog.mockResolvedValueOnce(quieto).mockResolvedValue(bajando);
    api.startModelDownload.mockResolvedValue({});
    api.pauseModelDownload.mockResolvedValue(null);
    render(<LocalModelTiles />);

    const button = await screen.findByRole("button", { name: "Descargar Qwen3 1.7B" });
    fireEvent.click(button);
    // Con el pedido en vuelo el botón espera: dos clics no mandan dos órdenes.
    fireEvent.click(button);

    const bar = await screen.findByRole("progressbar", { name: "Descarga de Qwen3 1.7B" });
    expect(api.startModelDownload).toHaveBeenCalledWith("qwen3-1.7b");
    expect(api.startModelDownload).toHaveBeenCalledTimes(1);
    expect(bar.getAttribute("aria-valuenow")).toBe("42");
    expect(screen.getByText("bajando · 42 %")).toBeTruthy();
    // Mientras baja no se ofrece descargar de nuevo: se pausa o se cancela.
    expect(screen.queryByRole("button", { name: "Descargar Qwen3 1.7B" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Pausar la descarga de Qwen3 1.7B" }));
    await waitFor(() => expect(api.pauseModelDownload).toHaveBeenCalledWith("qwen3-1.7b"));
    expect(screen.getByRole("button", { name: "Cancelar la descarga de Qwen3 1.7B" })).toBeTruthy();
  });

  it("con el host caído deja de preguntar por el avance y lo dice", async () => {
    const bajando = catalog(
      [model("qwen3-1.7b", "Qwen3 1.7B", { download: { status: "running", total_bytes: 1000, done_bytes: 420, progress: 0.42, current_file: "a.gguf", error: null } })],
      "qwen3-1.7b",
    );
    api.getModelCatalog.mockResolvedValueOnce(bajando).mockRejectedValue(new Error("caído"));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<LocalModelTiles />);
      await screen.findByRole("progressbar", { name: "Descarga de Qwen3 1.7B" });

      // De a un tic, dejando que React redibuje entre uno y otro, como pasa con el reloj de verdad.
      const tics = async (n: number) => {
        for (let i = 0; i < n; i += 1) await act(async () => void (await vi.advanceTimersByTimeAsync(1500)));
      };
      await tics(6);

      expect(screen.getByRole("alert").textContent).toContain("El host dejó de responder");
      // La primera lectura anduvo y las tres siguientes no: ahí se deja de preguntar.
      expect(api.getModelCatalog).toHaveBeenCalledTimes(4);
      await tics(4);
      expect(api.getModelCatalog).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("no ofrece descargar lo instalado, lo que no entra ni lo que no tiene origen verificado", async () => {
    api.getModelCatalog.mockResolvedValue(
      catalog(
        [
          model("a", "Instalado", { installed: true }),
          model("b", "No entra", { fit: "no entra", runs_on: null }),
          model("c", "Sin origen", { downloadable: false }),
          model("d", "Pausado", { download: { status: "paused", total_bytes: 10, done_bytes: 5, progress: 0.5, current_file: "x", error: null } }),
        ],
        "a",
      ),
    );
    render(<LocalModelTiles />);

    await screen.findByRole("list", { name: "Modelos locales" });
    for (const name of ["Instalado", "No entra", "Sin origen"]) {
      expect(screen.queryByRole("button", { name: `Descargar ${name}` }), name).toBeNull();
    }
    expect(screen.getByRole("button", { name: "Reanudar Pausado" })).toBeTruthy();
    expect(screen.getByText("en pausa · 50 %")).toBeTruthy();
  });

  it("si el host rechaza la descarga (falta disco) o un archivo no coincide, el motivo queda a la vista", async () => {
    api.getModelCatalog.mockResolvedValue(
      catalog(
        [
          model("a", "Con error", { download: { status: "error", total_bytes: 10, done_bytes: 0, progress: 0, current_file: "x", error: "x.gguf no coincide con el del catálogo: se descartó." } }),
          model("b", "Sin lugar", {}),
        ],
        "a",
      ),
    );
    api.startModelDownload.mockRejectedValue(new Error("Falta disco: quedan por bajar 5.2 GB y hay 1.0 GB libres."));
    render(<LocalModelTiles />);

    expect(await screen.findByText(/Con error: x.gguf no coincide/)).toBeTruthy();
    // El nombre accesible dice lo mismo que el botón.
    expect(screen.getByRole("button", { name: "Reintentar Con error" }).textContent).toBe("Reintentar");
    fireEvent.click(screen.getByRole("button", { name: "Descargar Sin lugar" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Sin lugar: Falta disco");
  });

  // Lucas, 24/11: donde se descarga, Daimon-O se reconoce por su monitor, como en el desplegable.
  it("Daimon-O lleva su monitor y los demás el logo de su autor", async () => {
    api.getModelCatalog.mockResolvedValue(
      catalog([model("daimon-o", "Daimon-O", {}), model("qwen3-1.7b", "Qwen3 1.7B", {})], "daimon-o"),
    );
    render(<LocalModelTiles />);

    const list = await screen.findByRole("list", { name: "Modelos locales" });
    expect(within(list).getByText("Daimon-O").closest("li")?.querySelector("[data-daimon-monitor]")).not.toBeNull();
    const qwen = within(list).getByText("Qwen3 1.7B").closest("li") as HTMLElement;
    expect(qwen.querySelector("[data-daimon-monitor]")).toBeNull();
    expect(qwen.querySelector('[data-provider-logo="dashscope"]')).not.toBeNull();
  });
});

describe("LocalModelTiles: mientras el host mide el equipo", () => {
  it("el lugar de la sección está desde el primer dibujo, y se llena cuando llega el catálogo", async () => {
    let entregar: (value: ModelCatalog) => void = () => undefined;
    api.getModelCatalog.mockReturnValue(new Promise<ModelCatalog>((resolve) => (entregar = resolve)));
    const view = render(<LocalModelTiles />);

    // Antes de que conteste: el título y el aviso, no un hueco que después empuja lo de abajo.
    expect(screen.getByText("Modelos locales")).toBeTruthy();
    expect(view.container.querySelector("[data-models-loading]")!.textContent).toContain("Mirando qué modelos entran");

    await act(async () => entregar(catalog([model("qwen3-1.7b", "Qwen3 1.7B", {})], "qwen3-1.7b")));

    expect(await screen.findByRole("list", { name: "Modelos locales" })).toBeTruthy();
    expect(view.container.querySelector("[data-models-loading]")).toBeNull();
  });

  it("si el host no tiene catálogo (uno anterior), la sección desaparece en vez de quedar esperando", async () => {
    api.getModelCatalog.mockRejectedValue(new Error("404"));
    const view = render(<LocalModelTiles />);

    await waitFor(() => expect(view.container.querySelector("section")).toBeNull());
  });
});

describe("LocalModelTiles: qué es cada modelo y cuál se usa", () => {
  const dos = (activo: "daimon-o" | "gemma-4-e4b", change: ModelSwitch | null = null) =>
    catalog(
      [
        model("daimon-o", "Daimon-O", {
          does: "Conversa, lee capturas, describe imágenes y programa.",
          parts: ["Gemma 4 E2B", "GLM-OCR", "Qwen3-VL 2B", "Mellum 2.1"],
          capabilities: ["chat", "images", "captures", "code"],
          installed: true, usable: true, active: activo === "daimon-o",
        }),
        model("gemma-4-e4b", "Gemma 4 E4B", { does: "Conversa y ve imágenes.", capabilities: ["chat", "images"], installed: true, usable: true, active: activo === "gemma-4-e4b" }),
        // Uno que este catálogo no conoce (un host de otra versión): sin capacidades ni «usable».
        model("modelo-ajeno", "Modelo ajeno", { installed: true }),
      ],
      "daimon-o",
      change,
    );
  const tile = (name: string) => screen.getByText(name).closest("li") as HTMLElement;

  it("cada cajita muestra con íconos qué hace el modelo; las palabras y qué trae adentro van en el «?»", async () => {
    api.getModelCatalog.mockResolvedValue(dos("daimon-o"));
    render(<LocalModelTiles />);
    await screen.findByRole("list", { name: "Modelos locales" });

    const puede = (name: string) =>
      [...tile(name).querySelectorAll("[data-model-can] li")].map((li) => li.getAttribute("aria-label"));
    expect(puede("Daimon-O")).toEqual(["Conversa", "Ve imágenes", "Lee el texto de capturas", "Programa"]);
    expect(puede("Gemma 4 E4B")).toEqual(["Conversa", "Ve imágenes"]);
    // La frase ya no ocupa la cajita.
    expect(tile("Daimon-O").textContent).not.toContain("Conversa, lee capturas");
    // El de código no es una cajita aparte: viene adentro de Daimon-O, y eso se dice en el «?».
    fireEvent.click(screen.getByRole("button", { name: "Qué es «Daimon-O»" }));
    const ayuda = screen.getByRole("dialog").textContent;
    expect(ayuda).toContain("Conversa, lee capturas, describe imágenes y programa.");
    expect(ayuda).toContain("Trae Gemma 4 E2B, GLM-OCR, Qwen3-VL 2B, Mellum 2.1.");
    // Un host anterior no manda capacidades: queda la frase.
    expect(tile("Modelo ajeno").querySelector("[data-model-does]")).not.toBeNull();
  });

  // «que muestre de qué modelos está formado, para tener algo visual de eso».
  it("Daimon-O muestra el logo del autor de cada modelo que trae; uno que es un solo modelo, ninguno", async () => {
    const conAjeno = dos("daimon-o");
    conAjeno.models[0]!.parts = ["Gemma 4 E2B", "GLM-OCR", "Qwen3-VL 2B", "Mellum 2.1", "Modelo sin autor conocido"];
    api.getModelCatalog.mockResolvedValue(conAjeno);
    render(<LocalModelTiles />);
    await screen.findByRole("list", { name: "Modelos locales" });

    const partes = [...tile("Daimon-O").querySelectorAll("[data-model-parts] li")];
    expect(partes.map((li) => li.getAttribute("aria-label"))).toEqual([
      "Gemma 4 E2B, de Google Gemini",
      "GLM-OCR, de Z.ai / GLM",
      "Qwen3-VL 2B, de Qwen",
      "Mellum 2.1, de JetBrains",
    ]);
    // Cada uno con el archivo de su logo, y el cartelito dice lo mismo que el nombre accesible.
    expect(partes.map((li) => li.querySelector("[data-provider-logo]")?.getAttribute("data-provider-logo"))).toEqual(["gemini", "zhipu", "dashscope", "jetbrains"]);
    expect(partes.every((li) => li.getAttribute("title") === li.getAttribute("aria-label"))).toBe(true);
    expect(tile("Gemma 4 E4B").querySelector("[data-model-parts]")).toBeNull();
    expect(tile("Modelo ajeno").querySelector("[data-model-parts]")).toBeNull();
  });

  it("marca el que está en uso y ofrece «Usar» sólo en los que se pueden poner en uso", async () => {
    api.getModelCatalog.mockResolvedValue(dos("daimon-o"));
    render(<LocalModelTiles />);
    await screen.findByRole("list", { name: "Modelos locales" });

    expect(tile("Daimon-O").textContent).toContain("en uso");
    expect(screen.queryByRole("button", { name: "Usar Daimon-O" })).toBeNull();
    expect(screen.getByRole("button", { name: "Usar Gemma 4 E4B" })).toBeTruthy();
    // Instalado pero la app todavía no sabe usarlo: sin botón, no con uno que falle.
    expect(screen.queryByRole("button", { name: "Usar Modelo ajeno" })).toBeNull();
  });

  it("«Usar» pide el cambio, lo muestra en curso aunque el host no conteste y termina cuando el host lo confirma", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.getModelCatalog.mockResolvedValue(dos("daimon-o"));
      api.useModel.mockResolvedValue({ switching: "gemma-4-e4b" });
      render(<LocalModelTiles />);
      fireEvent.click(await screen.findByRole("button", { name: "Usar Gemma 4 E4B" }));

      await waitFor(() => expect(tile("Gemma 4 E4B").textContent).toContain("cambiando a este modelo…"));
      expect(api.useModel).toHaveBeenCalledWith("gemma-4-e4b");
      // Con un cambio en curso no se ofrece otro.
      expect(screen.queryByRole("button", { name: /^Usar / })).toBeNull();

      // El host se está reiniciando: varias lecturas fallan y no es una caída.
      api.getModelCatalog.mockRejectedValue(new Error("Failed to fetch"));
      for (let i = 0; i < 5; i += 1) await act(async () => void (await vi.advanceTimersByTimeAsync(1500)));
      expect(tile("Gemma 4 E4B").textContent).toContain("cambiando a este modelo…");
      expect(screen.queryByRole("alert")).toBeNull();

      api.getModelCatalog.mockResolvedValue(dos("gemma-4-e4b", { state: "listo", to: "gemma-4-e4b", from: "daimon-o" }));
      await act(async () => void (await vi.advanceTimersByTimeAsync(1500)));
      await waitFor(() => expect(tile("Gemma 4 E4B").textContent).toContain("en uso"));
      expect(tile("Gemma 4 E4B").textContent).not.toContain("cambiando");
      expect(screen.getByRole("button", { name: "Usar Daimon-O" })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("si el modelo nuevo no levanta, dice por qué y sigue en uso el de antes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.getModelCatalog.mockResolvedValue(dos("daimon-o"));
      api.useModel.mockResolvedValue({ switching: "gemma-4-e4b" });
      render(<LocalModelTiles />);
      fireEvent.click(await screen.findByRole("button", { name: "Usar Gemma 4 E4B" }));
      await waitFor(() => expect(tile("Gemma 4 E4B").textContent).toContain("cambiando"));

      api.getModelCatalog.mockResolvedValue(
        dos("daimon-o", { state: "error", to: "gemma-4-e4b", from: "daimon-o", error: "Gemma 4 E4B no levantó. Quedó en uso el modelo de antes." }),
      );
      await act(async () => void (await vi.advanceTimersByTimeAsync(1500)));

      expect((await screen.findByRole("alert")).textContent).toContain("Gemma 4 E4B no levantó. Quedó en uso el modelo de antes.");
      expect(tile("Daimon-O").textContent).toContain("en uso");
      expect(screen.getByRole("button", { name: "Usar Gemma 4 E4B" })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("si el host rechaza el pedido, el motivo queda a la vista y nada queda cambiando", async () => {
    api.getModelCatalog.mockResolvedValue(dos("daimon-o"));
    api.useModel.mockRejectedValue(new Error("Ya hay un cambio de modelo en curso."));
    render(<LocalModelTiles />);
    fireEvent.click(await screen.findByRole("button", { name: "Usar Gemma 4 E4B" }));

    expect((await screen.findByRole("alert")).textContent).toContain("Ya hay un cambio de modelo en curso.");
    expect(tile("Gemma 4 E4B").textContent).not.toContain("cambiando");
  });

  it("con un host anterior a esta pantalla (sin `parts`) la cajita se dibuja igual", async () => {
    const viejo = model("daimon-o", "Daimon-O", { installed: true }) as Partial<typeof dos extends never ? never : ReturnType<typeof model>>;
    delete viejo.parts;
    delete viejo.active;
    delete viejo.usable;
    api.getModelCatalog.mockResolvedValue({ ...catalog([], "daimon-o"), switch: undefined, models: [viejo] });
    render(<LocalModelTiles />);

    await screen.findByRole("list", { name: "Modelos locales" });
    expect(tile("Daimon-O").textContent).toContain("entra · instalado");
    expect(screen.queryByRole("button", { name: "Usar Daimon-O" })).toBeNull();
  });

  it("un cambio pedido desde otra ventana también se ve en curso", async () => {
    api.getModelCatalog.mockResolvedValue(dos("daimon-o", { state: "cambiando", to: "gemma-4-e4b", from: "daimon-o" }));
    render(<LocalModelTiles />);

    await waitFor(() => expect(tile("Gemma 4 E4B").textContent).toContain("cambiando a este modelo…"));
    expect(screen.queryByRole("button", { name: /^Usar / })).toBeNull();
  });
});
