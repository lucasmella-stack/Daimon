// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { BotModelCatalog } from "@daimon/core";

import { BotModelPicker } from "./BotModelPicker";

afterEach(cleanup);

const CATALOG: BotModelCatalog = {
  local: { ref: "local", model: "qwen3-vl-30b", provider: null, variants: [] },
  cloud: [
    { ref: "connection:pc_1/deepseek-flash", model: "deepseek-flash", provider: "deepseek", variants: ["low", "high", "max"] },
    { ref: "connection:pc_1/deepseek-v4-pro", model: "deepseek-v4-pro", provider: "deepseek", variants: ["high"] },
    { ref: "connection:pc_2/glm-5.2", model: "glm-5.2", provider: "zhipu", variants: [] },
  ],
  cloud_default: "connection:pc_1/deepseek-flash",
};

function open(value = { model: "connection:pc_1/deepseek-flash", effort: "max" }) {
  const onChange = vi.fn();
  const onOpen = vi.fn();
  render(<BotModelPicker value={value} catalog={CATALOG} onChange={onChange} onOpen={onOpen} label="Modelo de Ecobot" />);
  fireEvent.click(screen.getByRole("button", { name: /Modelo de Ecobot/ }));
  return { onChange, onOpen };
}

describe("BotModelPicker", () => {
  it("muestra el modelo y el esfuerzo como en la caja del chat", () => {
    render(
      <BotModelPicker value={{ model: "connection:pc_1/deepseek-flash", effort: "high" }} catalog={CATALOG} onChange={vi.fn()} />,
    );

    expect(screen.getByRole("button", { name: "Modelo: deepseek-flash" })).toBeTruthy();
    expect(screen.getByText("Alto")).toBeTruthy();
  });

  it("con nombre real se ve como en la charla, no por su id", () => {
    const catalog = {
      ...CATALOG,
      cloud: CATALOG.cloud.map((o) => (o.model === "deepseek-flash" ? { ...o, name: "DeepSeek V4.1 Flash 1017" } : o)),
    };
    render(<BotModelPicker value={{ model: "connection:pc_1/deepseek-flash", effort: "" }} catalog={catalog} onChange={vi.fn()} />);

    expect(screen.getByRole("button", { name: "Modelo: DeepSeek V4.1 Flash 1017" })).toBeTruthy();
  });

  it("el modelo local de Daimon se llama Daimon-O en el botón y en la lista", () => {
    const catalog = { ...CATALOG, local: { ...CATALOG.local, model: "daimon-charla" } };
    render(<BotModelPicker value={{ model: "local", effort: "" }} catalog={catalog} onChange={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Modelo: Daimon-O" }));
    expect(screen.getByRole("menuitemradio", { name: /Daimon-O/ })).toBeTruthy();
    expect(screen.queryByText("daimon-charla")).toBeNull();
  });

  it("elegir otro modelo conserva el esfuerzo si lo tiene y si no vuelve a Default", () => {
    const { onChange, onOpen } = open();
    expect(onOpen).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("menuitemradio", { name: /deepseek-v4-pro/ }));
    expect(onChange).toHaveBeenLastCalledWith({ model: "connection:pc_1/deepseek-v4-pro", effort: "" });
  });

  it("el buscador filtra los modelos", () => {
    open();

    fireEvent.change(screen.getByLabelText("Buscar modelo"), { target: { value: "glm" } });

    expect(screen.queryByRole("menuitemradio", { name: /deepseek-flash/ })).toBeNull();
    expect(screen.getByRole("menuitemradio", { name: /glm-5.2/ })).toBeTruthy();
  });

  it("la pestaña Local sólo muestra; el modelo cambia al elegirlo", () => {
    const { onChange } = open();

    fireEvent.click(screen.getByRole("radio", { name: /Local/ }));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitemradio", { name: /qwen3-vl 30b|Qwen3-VL 30B/i }));
    expect(onChange).toHaveBeenLastCalledWith({ model: "local", effort: "" });
  });

  it("la lista lleva los logos y un título por proveedor; el buscador y la ruta van al pie", () => {
    open();
    const titles = screen.getAllByText(/DeepSeek|Z\.ai/).map((el) => el.textContent);
    expect(titles).toContain("DeepSeek");
    expect(titles).toContain("Z.ai / GLM");
    // Un solo título aunque el grupo tenga dos modelos.
    expect(screen.getAllByText("DeepSeek")).toHaveLength(1);
    expect(document.querySelectorAll('[data-provider-logo="deepseek"]').length).toBeGreaterThan(0);
    const search = screen.getByLabelText("Buscar modelo");
    const list = screen.getByRole("menu", { name: "Modelos" });
    expect(list.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("buscar no se come el título del grupo", () => {
    open();
    fireEvent.change(screen.getByLabelText("Buscar modelo"), { target: { value: "v4" } });
    expect(screen.getByText("DeepSeek")).toBeTruthy();
    expect(screen.getByRole("menuitemradio", { name: /deepseek-v4-pro/ })).toBeTruthy();
  });

  it("el esfuerzo no va en el desplegable: se elige al lado del modelo", () => {
    const { onChange } = open();
    expect(screen.queryByText("Más inteligente")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Esfuerzo: Máximo" }));
    expect(screen.getByText("Más inteligente")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("slider"), { key: "Home" });
    expect(onChange).toHaveBeenLastCalledWith({ model: "connection:pc_1/deepseek-flash", effort: "" });
  });

  it("sin catálogo no se puede tocar", () => {
    render(<BotModelPicker value={{ model: "local", effort: "" }} catalog={null} onChange={vi.fn()} />);

    expect((screen.getByRole("button", { name: /Modelo/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("BotModelPicker: gratis", () => {
  it("los modelos gratis van primero en Nube, detrás del que está en uso, bajo un título que avisa del uso de los datos", () => {
    const catalog: BotModelCatalog = {
      ...CATALOG,
      cloud: [
        ...CATALOG.cloud,
        { ref: "connection:pc_9/nvidia/nemotron:free", model: "nvidia/nemotron:free", provider: "openrouter", variants: [], free: true },
        { ref: "connection:pc_9/openrouter/free", model: "openrouter/free", provider: "openrouter", variants: [], free: true },
      ],
    };
    render(<BotModelPicker value={{ model: "connection:pc_1/deepseek-flash", effort: "" }} catalog={catalog} onChange={vi.fn()} label="Modelo de Ecobot" />);
    fireEvent.click(screen.getByRole("button", { name: /Modelo de Ecobot/ }));

    const texto = (document.querySelector('[data-model-list="cloud"]') as HTMLElement).textContent ?? "";
    expect(texto.split("Gratis · pueden entrenar con tus datos").length - 1).toBe(1);
    expect(texto.indexOf("deepseek-flash")).toBeLessThan(texto.indexOf("nvidia/nemotron:free"));
    expect(texto.indexOf("nvidia/nemotron:free")).toBeLessThan(texto.indexOf("glm-5.2"));
    expect(texto.indexOf("openrouter/free")).toBeLessThan(texto.indexOf("glm-5.2"));
  });
});
