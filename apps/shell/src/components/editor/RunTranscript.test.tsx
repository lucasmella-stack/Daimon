// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { RunTranscript } from "./RunTranscript";
import type { RunTaskDetail } from "../../hooks/useAgentKernel";

afterEach(() => cleanup());

function task(overrides: Partial<RunTaskDetail> = {}): RunTaskDetail {
  return { id: "t1", title: "Investigar el repositorio", agentId: "researcher", status: "completed", output: "", error: "", model: "", progress: null, ...overrides };
}

/**
 * Escribir en el editor arranca un equipo, no un chat: lo que hay para leer es
 * el objetivo que mandaste y lo que dejó escrito cada agente. Antes nada de eso
 * se dibujaba —sólo la tarjeta de estado— y por eso la pantalla se veía vacía.
 */
describe("RunTranscript", () => {
  it("muestra el objetivo como tu mensaje y la salida de cada agente", () => {
    render(
      <RunTranscript
        objective="Corregí la regresión de subtract"
        tasks={[
          task({ output: "Encontré el bug en calculator.py" }),
          task({ id: "t2", title: "Implementar", agentId: "opencode-qwen", output: "Listo, un archivo tocado." }),
        ]}
      />,
    );
    expect(screen.getByText("Corregí la regresión de subtract")).toBeTruthy();
    expect(screen.getByText(/Listo, un archivo tocado/)).toBeTruthy();
    // El paso intermedio va plegado (17/11) y se abre con un toque.
    expect(screen.queryByText(/Encontré el bug/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Investigar el repositorio" }));
    expect(screen.getByText(/Encontré el bug/)).toBeTruthy();
    // El id interno del agente no se lee en la pantalla: va en el título, al pasar.
    expect(screen.queryByText("researcher")).toBeNull();
    expect(screen.queryByText("opencode-qwen")).toBeNull();
    expect(screen.getAllByTestId("agent-badge")[0]!.getAttribute("title")).toBe("researcher");
  });

  // 22/11: «sigue apareciendo ese enunciado de la tarea… ya tenemos el cartel de abajo».
  it("una tarea en marcha no repite su título: se ve qué hace, y el nombre lo dice el cartel", () => {
    render(<RunTranscript objective="x" tasks={[task({ status: "running", output: "" })]} />);
    expect(screen.queryByText("Investigar el repositorio")).toBeNull();
    expect(screen.getAllByText(/trabajando/i)).toHaveLength(1);
  });

  it("con una sola tarea terminada va la respuesta sola, sin rótulo", () => {
    render(<RunTranscript objective="x" tasks={[task({ output: "Son cuatro funciones." })]} />);
    expect(screen.getByText("Son cuatro funciones.")).toBeTruthy();
    expect(screen.queryByText("Investigar el repositorio")).toBeNull();
  });

  it("con varias tareas, las terminadas llevan su rótulo y la que corre no", () => {
    render(
      <RunTranscript
        objective="x"
        tasks={[
          task({ id: "a", title: "Implementar y probar", output: "hecho" }),
          task({ id: "b", title: "Revisar cambios", status: "running" }),
        ]}
      />,
    );
    expect(screen.getByText("Implementar y probar")).toBeTruthy();
    expect(screen.queryByText("Revisar cambios")).toBeNull();
  });

  // 30/11: «están volviendo a aparecer los enunciados de las tareas»: las que esperaban turno se
  // listaban en el hilo («Implementar y probar · esperando») y otra vez en el recuadro.
  it("las tareas que todavía no empezaron no se listan: están en el badge", () => {
    render(
      <RunTranscript
        objective="x"
        tasks={[
          task({ id: "a", title: "Investigar el repositorio", output: "hallazgos" }),
          task({ id: "b", title: "Diseñar la implementación", status: "running" }),
          task({ id: "c", title: "Implementar y probar", status: "blocked", output: "" }),
          task({ id: "d", title: "Revisar cambios", status: "pending", output: "" }),
        ]}
      />,
    );
    expect(screen.getByText("Investigar el repositorio")).toBeTruthy();
    expect(screen.queryByText("Implementar y probar")).toBeNull();
    expect(screen.queryByText("Revisar cambios")).toBeNull();
    expect(screen.queryByText("esperando")).toBeNull();
    expect(screen.queryByText("en cola")).toBeNull();
  });

  // 28/12, Lucas: la espera no va en el cuadro de texto; «que en la reflexión de los ojitos se vea».
  it.each([
    ["recién mandado, sin tareas", []],
    ["con la tarea sin tomar", [task({ status: "ready" })]],
    ["entre una tarea y la siguiente", [task({ id: "a", output: "hallazgos" }), task({ id: "b", status: "leased" })]],
  ])("en marcha y nadie empezó (%s): los ojitos dicen que se prepara", (_case, tasks) => {
    const { container } = render(<RunTranscript objective="x" tasks={tasks} live />);
    const line = screen.getByText("preparando…").closest("p")!;
    expect(line.querySelector("[data-thinking-eyes], svg")).toBeTruthy();
    expect(screen.queryByText("en cola")).toBeNull();
    expect(container.querySelectorAll("article")).toHaveLength(tasks.length > 1 ? 1 : 0);
  });

  // 28/12: con todos los lugares ocupados decía «preparando…» durante minutos y parecía colgado.
  it("espera su turno: los ojitos dicen detrás de cuántas está", () => {
    render(
      <RunTranscript objective="x" live tasks={[task({ status: "ready", progress: { text: "En la cola: hay 4 tareas en marcha", since: 0 } })]} />,
    );
    const line = screen.getByText("En la cola: hay 4 tareas en marcha").closest("p")!;
    expect(line.querySelector("[data-thinking-eyes], svg")).toBeTruthy();
    expect(screen.queryByText("preparando…")).toBeNull();
  });

  it.each([
    ["ya trabaja", [task({ status: "running" })], true],
    ["espera un permiso", [task({ id: "a", status: "waiting_approval" }), task({ id: "b", status: "ready" })], true],
    ["terminó", [task({ output: "hecho" })], true],
    ["no está en marcha", [task({ status: "ready" })], false],
  ])("si %s, no dice que se prepara", (_case, tasks, live) => {
    render(<RunTranscript objective="x" tasks={tasks} live={live} />);
    expect(screen.queryByText("preparando…")).toBeNull();
  });

  it("una sola tarea que quedó sin respuesta dice en qué quedó", () => {
    render(<RunTranscript objective="x" tasks={[task({ status: "cancelled", output: "" })]} />);
    expect(screen.getByText(/cancelada/i)).toBeTruthy();
  });

  it("el error de una tarea se lee, no se pierde", () => {
    render(<RunTranscript objective="x" tasks={[task({ status: "failed", error: "timeout del modelo" })]} />);
    const error = screen.getByText(/timeout del modelo/);
    expect(error).toBeTruthy();
    expect(error.className).toMatch(/rose/);
  });

  // 20/11, Lucas: la burbuja del pedido sin línea marcada; un fondo un poco más claro la separa.
  it("la burbuja del pedido no lleva borde: la separa su fondo", () => {
    render(<RunTranscript objective="Sumá un test" tasks={[]} />);
    const bubble = screen.getByText("Sumá un test");
    expect(bubble.className).not.toMatch(/\bborder\b/);
    expect(bubble.className).toContain("bg-(--ed-bubble)");
  });

  it("sin tareas todavía, sólo se ve el objetivo", () => {
    render(<RunTranscript objective="Arreglá el login" tasks={[]} />);
    expect(screen.getByText("Arreglá el login")).toBeTruthy();
    expect(screen.queryByRole("article")).toBeNull();
  });

  it("el Equipo se lee: sello con puesto y modelo, la spec legible y el veredicto", () => {
    const spec = JSON.stringify({
      spec: "Que answer() devuelva 42.",
      tasks: [{ title: "Cambiar answer", instructions: "..." }],
    });
    render(
      <RunTranscript
        objective="x"
        tasks={[
          task({ id: "a", title: "Spec del Arquitecto", agentId: "arquitecto", output: spec, model: "deepseek-v4-pro" }),
          task({ id: "p", title: "Micro-tarea 1/1: Cambiar answer", agentId: "peon", output: "hecho", model: "qwen3-vl-30b" }),
          task({
            id: "r",
            title: "Revisión: Micro-tarea 1/1: Cambiar answer",
            agentId: "arquitecto-revision",
            output: '{"approved": false, "correction": "Falta el test."}',
            model: "deepseek-v4-pro",
          }),
        ]}
      />,
    );
    const badges = screen.getAllByTestId("agent-badge").map((badge) => badge.textContent);
    expect(badges).toEqual([
      "Arquitecto",
      "Peón",
      "Arquitecto · revisión · devuelta",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Spec del Arquitecto" }));
    expect(screen.getByText("Micro-tareas:")).toBeTruthy();
    expect(screen.getByRole("listitem").textContent).toBe("Cambiar answer");
    expect(screen.getByText("Devuelta: Falta el test.")).toBeTruthy();
  });

  it("la respuesta del agente sale con formato y el error no", () => {
    const { container } = render(
      <RunTranscript
        objective="x"
        tasks={[
          task({ id: "t1", status: "completed", output: "**listo**" }),
          task({ id: "t2", status: "failed", error: "**falló**" }),
        ]}
      />,
    );
    expect(container.querySelector("strong")?.textContent).toBe("listo");
    expect(screen.getByText("**falló**").className).toContain("text-rose-400");
  });
});

describe("RunTranscript: lo que está haciendo, en vivo", () => {
  afterEach(() => vi.useRealTimers());

  // 18/11: el tiempo va una sola vez, en la línea de arriba del cuadro.
  it("una tarea en curso muestra lo que está haciendo, sin un reloj propio", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    render(
      <RunTranscript
        objective="x"
        tasks={[task({ status: "running", progress: { text: "Leyendo precios.py", since: 88_000 } })]}
      />,
    );
    expect(screen.getByText("Leyendo precios.py")).toBeTruthy();
    expect(screen.queryByText("0:12")).toBeNull();
  });

  // 21/11: lo que se mueve son los ojitos del chat, no un punto (la quietud a pedido va en el CSS).
  it("mientras corre se ven los ojitos y un solo renglón con lo que hace", () => {
    const { container } = render(
      <RunTranscript objective="x" tasks={[task({ status: "running", progress: { text: "Leyendo precios.py", since: 0 } })]} />,
    );
    const live = container.querySelector("[data-live-task]");
    expect(live?.querySelectorAll("[data-thinking-eye]")).toHaveLength(2);
    expect(live?.textContent).toBe("Leyendo precios.py");
    expect(screen.queryByText(/trabajando/i)).toBeNull();
  });

  it("lo que pensó antes del paso se abre debajo, y sin pensamiento no hay hueco", () => {
    const progress = { text: "Pensando el siguiente paso…", since: 0, thought: "Primero miro dónde está el IVA." };
    const { container, rerender } = render(<RunTranscript objective="x" tasks={[task({ status: "running", progress })]} />);
    expect(container.querySelector("[data-live-thought]")?.textContent).toBe("Primero miro dónde está el IVA.");
    rerender(<RunTranscript objective="x" tasks={[task({ status: "running", progress: { text: "Leyendo a.py", since: 0 } })]} />);
    expect(container.querySelector("[data-live-thought]")).toBeNull();
  });

  it("una tarea terminada no muestra paso ni reloj", () => {
    render(<RunTranscript objective="x" tasks={[task({ status: "completed", output: "listo", progress: { text: "Leyendo a.py", since: 0 } })]} />);
    expect(screen.queryByText("Leyendo a.py")).toBeNull();
    expect(document.querySelector("[data-thinking-eyes]")).toBeNull();
  });

  // 17/11: para una función de una línea se leían cinco textos enteros antes de llegar al final.
  it("los pasos intermedios van plegados; la última respuesta y los errores, a la vista", () => {
    render(
      <RunTranscript
        objective="Agregá precio_final"
        tasks={[
          task({ id: "inv", output: "Leí precios.py entero" }),
          task({ id: "cod", title: "Implementar", agentId: "native-coder", output: "Agregué precio_final" }),
          task({ id: "rev", title: "Revisar", agentId: "native-reviewer", status: "failed", error: "el proveedor respondió 500" }),
          task({ id: "fin", title: "Cerrar", agentId: "coordinator", output: "Se agregó precio_final con 4 tests" }),
        ]}
      />,
    );
    expect(screen.queryByText(/Leí precios.py entero/)).toBeNull();
    expect(screen.queryByText(/Agregué precio_final/)).toBeNull();
    expect(screen.getByText(/el proveedor respondió 500/)).toBeTruthy();
    expect(screen.getByText(/Se agregó precio_final con 4 tests/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Implementar" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "Cerrar" })).toBeNull();
  });

  // 19/11: «ponele todo lo de la terminal así se ve».
  it("los pasos que hizo el agente van en su tarea; plegada la tarea, se pliegan con ella", () => {
    const steps = [{ tool: "run_command", text: "Corrí pytest -q", ok: true, detail: "pytest -q", output: "3 passed" }];
    render(
      <RunTranscript
        objective="Arreglá el IVA"
        tasks={[
          task({ id: "t1", title: "Implementar", output: "Cambié precios.py", steps }),
          task({ id: "t2", title: "Revisar", output: "Aprobado." }),
        ]}
      />,
    );
    // «Implementar» es un paso intermedio: plegado, sin su cuenta de pasos.
    expect(screen.queryByText("Ejecutó 1 comando")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Implementar/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ejecutó 1 comando" }));
    expect(screen.getByText("pytest -q")).toBeTruthy();
  });

  it("una tarea en marcha muestra sus pasos sin que haya que abrir nada", () => {
    const steps = [{ tool: "file_read", text: "Leí precios.py", ok: true, detail: "precios.py" }];
    render(<RunTranscript objective="x" tasks={[task({ status: "running", steps })]} />);
    expect(screen.getByText("Leí precios.py")).toBeTruthy();
  });

  it("lo que acaba de hacer no se dice dos veces: listado el paso, arriba queda sólo lo que hace ahora", () => {
    const steps = [{ tool: "file_read", text: "Leí precios.py", ok: true, detail: "precios.py" }];
    const progress = { text: "Leí precios.py · pensando el siguiente paso…", since: 0 };
    render(<RunTranscript objective="x" tasks={[task({ status: "running", steps, progress })]} />);
    expect(screen.getByText("Pensando el siguiente paso…")).toBeTruthy();
    expect(screen.getAllByText(/Leí precios.py/)).toHaveLength(1);
  });

  it("lo que contestó lleva al pie copiar y la hora; un error o una tarea en marcha, no", () => {
    const at = Date.now();
    render(<RunTranscript objective="x" tasks={[task({ output: "Listo.", updatedAt: at })]} />);
    expect(screen.getByTitle("Copiar")).toBeTruthy();
    expect(screen.getByText("Ahora")).toBeTruthy();
    cleanup();

    render(<RunTranscript objective="x" tasks={[task({ error: "se cayó el modelo", status: "failed" })]} />);
    expect(screen.queryByTitle("Copiar")).toBeNull();
    cleanup();

    render(<RunTranscript objective="x" tasks={[task({ status: "running", output: "a medias" })]} />);
    expect(screen.queryByTitle("Copiar")).toBeNull();
  });

  it("bifurcar una respuesta entrega lo que se pidió y lo que se contestó", () => {
    const onFork = vi.fn();
    render(
      <RunTranscript
        objective="¿Qué hace app.py?"
        tasks={[task({ output: "Define answer = 41." })]}
        answerActions={{ pinned: false, onFork }}
      />,
    );

    fireEvent.click(screen.getByTitle("Seguir desde acá en una sesión nueva"));

    expect(onFork).toHaveBeenCalledWith("¿Qué hace app.py?", "Define answer = 41.");
  });

  // 8/12 (Lucas, foto 1): dos tareas del equipo corrían a la vez y sus pasos salían pegados, sin
  // decir de quién era cada uno. El cartel de abajo nombra una sola.
  it("dos tareas en marcha a la vez llevan cada una su rótulo", () => {
    render(
      <RunTranscript
        objective="x"
        tasks={[
          task({ id: "a", title: "Investigar el repositorio", status: "running" }),
          task({ id: "b", title: "Diseñar la implementación", status: "running" }),
        ]}
      />,
    );
    expect(screen.getByText("Investigar el repositorio")).toBeTruthy();
    expect(screen.getByText("Diseñar la implementación")).toBeTruthy();
  });

  it("las fases se separan con una divisoria; una sola tarea no lleva ninguna", () => {
    const { unmount } = render(
      <RunTranscript
        objective="x"
        tasks={[
          task({ id: "a", title: "Investigar el repositorio", output: "leí todo" }),
          task({ id: "b", title: "Diseñar la implementación", output: "el plan" }),
          task({ id: "c", title: "Implementar y probar", status: "running" }),
        ]}
      />,
    );
    expect(screen.getAllByRole("separator")).toHaveLength(2);
    unmount();

    render(<RunTranscript objective="x" tasks={[task({ output: "Son cuatro funciones." })]} />);
    expect(screen.queryAllByRole("separator")).toHaveLength(0);
  });

  it("en el chat el pedido lleva el mismo globo que los mensajes del chat", () => {
    render(<RunTranscript objective="buscame una imagen" tasks={[]} bubble="chat" />);
    expect(screen.getByText("buscame una imagen").className).toContain("deck-block");
  });

  // 8/12: «estos badges no me gustan nada» — un recuadro con «native-researcher · deepseek-flash».
  // Y el modelo tampoco: «ya está seleccionado en el dropdown». Va en el título, al pasar.
  it("el sello de quién lo hizo no repite el modelo ni el id interno: fuera del Equipo no dice nada", () => {
    render(
      <RunTranscript
        objective="x"
        tasks={[
          task({ id: "a", title: "Investigar el repositorio", agentId: "native-researcher", output: "leí", model: "deepseek-flash" }),
          task({ id: "b", title: "Diseñar la implementación", agentId: "native-planner", output: "plan", model: "deepseek-flash" }),
        ]}
      />,
    );
    expect(screen.queryByText(/deepseek-flash/)).toBeNull();
    const [badge] = screen.getAllByTestId("agent-badge");
    expect(badge!.className).not.toMatch(/\bborder\b|\brounded\b/);
    expect(badge!.getAttribute("title")).toBe("native-researcher · deepseek-flash");
  });

  it("una tarea en marcha no dice «trabajando» junto a su nombre: ya se mueven los ojitos", () => {
    render(
      <RunTranscript
        objective="x"
        tasks={[
          task({ id: "a", title: "Investigar el repositorio", status: "running" }),
          task({ id: "b", title: "Diseñar la implementación", status: "running" }),
        ]}
      />,
    );
    expect(screen.getByText("Investigar el repositorio").parentElement?.textContent).not.toMatch(/trabajando/i);
  });
});
