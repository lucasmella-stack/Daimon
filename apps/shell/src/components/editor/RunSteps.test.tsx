// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { RunSteps } from "./RunSteps";
import { terminalText } from "../../app/runSteps";
import { stepsFromWire, type RunStep } from "@daimon/core";

afterEach(() => cleanup());

const READ: RunStep = { tool: "file_read", text: "Leí precios.py", ok: true, detail: "precios.py" };
const COMMAND: RunStep = { tool: "run_command", text: "Corrí pytest -q", ok: true, detail: "pytest -q", output: "exit 0\n3 passed" };
const EDIT: RunStep = { tool: "file_edit", text: "Edité precios.py", ok: true, detail: "precios.py", old: "IVA = 0.21", new: "IVA = 0.105" };
const FAILED: RunStep = { tool: "file_edit", text: "Edité a.py", ok: false, detail: "a.py", output: "error: no encontré ese texto" };

/**
 * Antes, de una tarea se veía el paso en curso y nada más: lo que el agente corrió y lo que le
 * salió no estaba en ningún lado.
 */
describe("RunSteps", () => {
  it("sin pasos no dibuja nada", () => {
    const { container } = render(<RunSteps steps={[]} live />);
    expect(container.firstChild).toBeNull();
  });

  it("mientras la tarea corre, los pasos están a la vista: el comando como se escribió", () => {
    render(<RunSteps steps={[READ, COMMAND]} live />);
    expect(screen.getByText("2 pasos · 1 comando")).toBeTruthy();
    expect(screen.getByText("Leí precios.py")).toBeTruthy();
    expect(screen.getByText("pytest -q")).toBeTruthy();
  });

  it("terminada, van plegados detrás de la cuenta y se abren al tocarla", () => {
    render(<RunSteps steps={[READ, COMMAND]} live={false} />);
    expect(screen.queryByText("Leí precios.py")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "2 pasos · 1 comando" }));
    expect(screen.getByText("Leí precios.py")).toBeTruthy();
  });

  it("tocar un comando muestra lo que salió", () => {
    render(<RunSteps steps={[COMMAND]} live />);
    expect(screen.queryByText(/3 passed/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /pytest -q/ }));
    expect(screen.getByText(/3 passed/)).toBeTruthy();
  });

  it("tocar una edición muestra qué salió y qué entró", () => {
    render(<RunSteps steps={[EDIT]} live />);
    fireEvent.click(screen.getByRole("button", { name: /Edité precios.py/ }));
    expect(screen.getByText("- IVA = 0.21")).toBeTruthy();
    expect(screen.getByText("+ IVA = 0.105")).toBeTruthy();
  });

  it("un paso que no salió se marca y dice por qué", () => {
    render(<RunSteps steps={[FAILED]} live />);
    expect(screen.getByText("no salió")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Edité a.py/ }));
    expect(screen.getByText("error: no encontré ese texto")).toBeTruthy();
  });

  it("un comando que terminó mal lo dice", () => {
    render(<RunSteps steps={[{ ...COMMAND, ok: false, output: "exit=1\n1 failed" }]} live />);
    expect(screen.getByText("terminó con error")).toBeTruthy();
  });

  // «exit=0» como primer renglón de la salida era ruido: va como marca al lado del comando.
  it("el código de salida va como marca al lado del comando, no dentro de la salida", () => {
    render(<RunSteps steps={[{ ...COMMAND, output: "exit=0\n3 passed" }]} live />);
    fireEvent.click(screen.getByRole("button", { name: /pytest/ }));
    expect(document.querySelector("[data-step-exit]")?.textContent).toBe("✓");
    expect(document.querySelector("[data-step-output]")?.textContent).toBe("3 passed");
  });

  it("un comando que falló muestra su código, y una salida que no empieza con «exit=» queda entera", () => {
    render(<RunSteps steps={[{ ...COMMAND, ok: false, output: "exit=2\nerror" }, { ...COMMAND, detail: "cat log", output: "línea\nexit=1" }]} live />);
    fireEvent.click(screen.getByRole("button", { name: /pytest/ }));
    expect(document.querySelector("[data-step-exit]")?.textContent).toBe("✗ 2");
    fireEvent.click(screen.getByRole("button", { name: /cat log/ }));
    expect(document.querySelectorAll("[data-step-exit]")).toHaveLength(1);
    expect(document.querySelectorAll("[data-step-output]")[1]?.textContent).toBe("línea\nexit=1");
  });

  it("una lectura no tiene nada que abrir: no es un botón", () => {
    render(<RunSteps steps={[READ]} live />);
    expect(screen.queryByRole("button", { name: /Leí precios.py/ })).toBeNull();
  });

  it("un comando se puede ver en la terminal; sin terminal, no se ofrece", () => {
    const onOpenTerminal = vi.fn();
    const { unmount } = render(<RunSteps steps={[COMMAND]} live onOpenTerminal={onOpenTerminal} />);
    fireEvent.click(screen.getByRole("button", { name: /pytest -q/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ver en la terminal" }));
    expect(onOpenTerminal).toHaveBeenCalledWith(COMMAND);
    unmount();
    render(<RunSteps steps={[COMMAND]} live />);
    fireEvent.click(screen.getByRole("button", { name: /pytest -q/ }));
    expect(screen.queryByRole("button", { name: "Ver en la terminal" })).toBeNull();
  });

  // 20/11, Lucas con una captura de Claude: «lo de la foto también ponéselo a Daimon». Un grupo
  // «Ejecutó 2 comandos» en un recuadro; adentro, cada comando en su bloque y la salida debajo.
  it("si sólo corrió comandos, el encabezado lo dice así", () => {
    render(<RunSteps steps={[COMMAND, { ...COMMAND, detail: "ruff check ." }]} live />);
    expect(screen.getByRole("button", { name: "Ejecutó 2 comandos" })).toBeTruthy();
    cleanup();
    render(<RunSteps steps={[COMMAND]} live />);
    expect(screen.getByRole("button", { name: "Ejecutó 1 comando" })).toBeTruthy();
  });

  it("los pasos van con una línea a la izquierda, sin recuadro", () => {
    render(<RunSteps steps={[READ, COMMAND]} live />);
    const holder = screen.getByRole("list", { name: "Pasos de la tarea" }).closest("[data-steps-list]");
    expect(holder).toBeTruthy();
    expect(holder!.className).toContain("border-l");
    expect(holder!.className).not.toContain("rounded");
  });

  it("el comando va en su bloque, con el programa resaltado, y la salida debajo, fuera del bloque", () => {
    render(<RunSteps steps={[{ ...COMMAND, detail: "grep -n 'IVA' precios.py" }]} live />);
    fireEvent.click(screen.getByRole("button", { name: /grep -n/ }));
    const block = document.querySelector("[data-step-command]")!;
    expect(block.textContent).toBe("$ grep -n 'IVA' precios.py");
    expect(block.querySelector("[data-token=program]")?.textContent).toBe("grep");
    expect(block.querySelector("[data-token=string]")?.textContent).toBe("'IVA'");
    const output = document.querySelector("[data-step-output]")!;
    expect(output.textContent).toContain("3 passed");
    expect(block.contains(output)).toBe(false);
  });

  it("un comando sin salida muestra sólo su bloque", () => {
    render(<RunSteps steps={[{ ...COMMAND, output: "exit=0" }, { ...COMMAND, detail: "true", output: "" , old: "x" }]} live />);
    fireEvent.click(screen.getAllByRole("button", { name: /pytest -q/ })[0]!);
    expect(document.querySelectorAll("[data-step-command]")).toHaveLength(1);
  });

  it("con muchos pasos se ven los últimos y los anteriores se piden", () => {
    const many = Array.from({ length: 10 }, (_, index) => ({ ...READ, text: `Leí ${index}.py` }));
    render(<RunSteps steps={many} live />);
    expect(screen.queryByText("Leí 0.py")).toBeNull();
    expect(screen.getByText("Leí 9.py")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ver los 4 anteriores" }));
    expect(screen.getByText("Leí 0.py")).toBeTruthy();
  });
});

describe("terminalText", () => {
  it("arma el comando con su salida, con los saltos que quiere la terminal y sin secuencias de control", () => {
    expect(terminalText({ ...COMMAND, output: "exit 0\n\u001b[31m3 passed" })).toBe("$ pytest -q\r\nexit 0\r\n[31m3 passed");
  });
});

describe("terminalText · controles de 8 bits (/optimus 21/11)", () => {
  it("quita también los C1: xterm toma 0x9b y 0x9d como CSI y OSC sin ESC adelante", () => {
    const salida = "antes\u009b2Jdespués \u009d52;c;SGVsbG8=\u009c fin";
    expect(terminalText({ ...COMMAND, output: salida })).toBe("$ pytest -q\r\nantes2Jdespués 52;c;SGVsbG8= fin");
  });
});

describe("stepsFromWire", () => {
  it("lee los pasos del host y descarta lo que no es un paso", () => {
    expect(stepsFromWire([{ tool: "file_read", text: "Leí a.py", ok: true, detail: "a.py" }, null, { tool: "x" }, "texto"])).toEqual([
      { tool: "file_read", text: "Leí a.py", ok: true, detail: "a.py", output: undefined, old: undefined, new: undefined },
    ]);
    expect(stepsFromWire(undefined)).toEqual([]);
    expect(stepsFromWire({ tool: "x" })).toEqual([]);
  });
});

/**
 * La corrida se consulta cada 2 s y llevaba la salida de todos los pasos de todas las tareas. Ahora
 * trae el renglón de cada paso (`more` dice si hay algo para abrir) y lo que salió se pide una vez,
 * al abrir el primero (21/11).
 */
describe("RunSteps con pasos livianos", () => {
  const LIGHT: RunStep = { tool: "run_command", text: "Corrí pytest -q", ok: true, detail: "pytest -q", more: true };
  const LIGHT_READ: RunStep = { tool: "file_read", text: "Leí precios.py", ok: true, detail: "precios.py" };

  it("no pide nada hasta que se abre un paso, y ahí pide los de esa tarea una sola vez", async () => {
    const loadSteps = vi.fn().mockResolvedValue([COMMAND, EDIT]);
    render(<RunSteps steps={[LIGHT, { ...EDIT, old: undefined, new: undefined, more: true }]} taskId="task_1" loadSteps={loadSteps} live />);
    expect(loadSteps).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /pytest -q/ }));
    expect(loadSteps).toHaveBeenCalledWith("task_1");
    expect(screen.getByRole("status").textContent).toBe("Trayendo lo que salió…");
    await waitFor(() => expect(screen.getByText(/3 passed/)).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /Edité precios.py/ }));
    expect(screen.getByText("- IVA = 0.21")).toBeTruthy();
    expect(loadSteps).toHaveBeenCalledTimes(1);
  });

  it("un paso sin nada más que mostrar no se ofrece para abrir", () => {
    render(<RunSteps steps={[LIGHT_READ]} taskId="task_1" loadSteps={vi.fn()} live />);
    expect(screen.queryByRole("button", { name: /Leí precios.py/ })).toBeNull();
  });

  it("si la tarea siguió y se abre un paso nuevo, se vuelven a pedir", async () => {
    const loadSteps = vi.fn().mockResolvedValueOnce([COMMAND]).mockResolvedValueOnce([COMMAND, EDIT]);
    const { rerender } = render(<RunSteps steps={[LIGHT]} taskId="task_1" loadSteps={loadSteps} live />);
    fireEvent.click(screen.getByRole("button", { name: /pytest -q/ }));
    await waitFor(() => expect(screen.getByText(/3 passed/)).toBeTruthy());

    rerender(<RunSteps steps={[LIGHT, { ...EDIT, old: undefined, new: undefined, more: true }]} taskId="task_1" loadSteps={loadSteps} live />);
    fireEvent.click(screen.getByRole("button", { name: /Edité precios.py/ }));
    await waitFor(() => expect(screen.getByText("+ IVA = 0.105")).toBeTruthy());
    expect(loadSteps).toHaveBeenCalledTimes(2);
  });

  it("si el host no contesta lo dice, y volver a abrir el paso reintenta", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const loadSteps = vi.fn().mockRejectedValueOnce(new Error("caído")).mockResolvedValueOnce([COMMAND]);
    render(<RunSteps steps={[LIGHT]} taskId="task_1" loadSteps={loadSteps} live />);
    const row = () => screen.getByRole("button", { name: /pytest -q/ });

    fireEvent.click(row());
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/No se pudo traer/));
    fireEvent.click(row());
    fireEvent.click(row());
    await waitFor(() => expect(screen.getByText(/3 passed/)).toBeTruthy());
    warn.mockRestore();
  });

  it("«Ver en la terminal» lleva el paso entero, no el renglón", async () => {
    const onOpenTerminal = vi.fn();
    render(<RunSteps steps={[LIGHT]} taskId="task_1" loadSteps={vi.fn().mockResolvedValue([COMMAND])} live onOpenTerminal={onOpenTerminal} />);
    fireEvent.click(screen.getByRole("button", { name: /pytest -q/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Ver en la terminal" }));
    expect(onOpenTerminal).toHaveBeenCalledWith(COMMAND);
  });

  it("`more` llega del host y lo que no es un booleano se ignora", () => {
    const [light, plain] = stepsFromWire([
      { tool: "run_command", text: "Corrí ls", ok: true, more: true },
      { tool: "file_read", text: "Leí a.py", ok: true, more: "sí" },
    ]);
    expect(light?.more).toBe(true);
    expect(plain && "more" in plain).toBe(false);
  });
});
