// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { MessageBubble } from "./MessageBubble";
import { AnswerVoiceContext } from "../../app/answerVoice";
import type { ChatMessage } from "../../hooks/useChat";
import type { RateResult } from "../../hooks/useConversationLifecycle";

/**
 * El 👍 llamaba a `onRate` y nunca reaccionaba a lo que pasaba después: un
 * click que funcionaba (200 OK) y uno que fallaba en silencio (401/503/red
 * caída) se veían EXACTAMENTE igual — nada cambiaba en la pantalla. Estos
 * tests prueban que ahora hay una señal visible en los dos casos.
 */

const ASSISTANT_MSG: ChatMessage = { role: "assistant", content: "una respuesta" };

afterEach(() => cleanup());

function renderBubble(onRate: (index: number, content: string) => Promise<RateResult>) {
  return render(<MessageBubble message={ASSISTANT_MSG} index={0} onRate={onRate} />);
}

describe("MessageBubble: calificar da una señal visible, no cae al vacío", () => {
  it("un segundo clic no vuelve a guardar el mismo recuerdo en misMEM", async () => {
    const onRate = vi.fn(async () => ({ ok: true }) as const);
    renderBubble(onRate);

    fireEvent.click(screen.getByTitle("Buena respuesta"));
    fireEvent.click(await screen.findByTitle("Calificado como buena respuesta"));

    await screen.findByTitle("Calificado como buena respuesta");
    expect(onRate).toHaveBeenCalledTimes(1);
  });

  it("un 👍 exitoso deja el ícono marcado", async () => {
    const onRate = vi.fn(async () => ({ ok: true }) as const);
    renderBubble(onRate);

    fireEvent.click(screen.getByTitle("Buena respuesta"));

    expect(await screen.findByTitle("Calificado como buena respuesta")).toBeTruthy();
  });

  it("no hay 👎 ni \"Corregir con Sensei\": el modo Sensei se retiró el 27/9/2026", () => {
    renderBubble(vi.fn(async () => ({ ok: true }) as const));

    expect(screen.queryByTitle(/mala respuesta/i)).toBeNull();
    expect(screen.queryByTitle(/sensei/i)).toBeNull();
  });

  it("un error de red también avisa, no queda igual que un click que nunca pasó", async () => {
    const onRate = vi.fn(async () => ({ ok: false, reason: "error" }) as const);
    renderBubble(onRate);

    fireEvent.click(screen.getByTitle("Buena respuesta"));

    expect(await screen.findByText(/no se pudo guardar la calificación/i)).toBeTruthy();
  });
});

describe("MessageBubble RAG sources", () => {
  it("lists the cited documents and pages under the answer", () => {
    render(
      <MessageBubble
        message={{
          role: "assistant",
          content: "Mide X.",
          daimon: { source: "rag", projectName: "Tesis", sources: [{ sourceId: "s", document: "paper.pdf", pages: [2, 5], bestPage: 5 }] },
        }}
        index={1}
      />,
    );
    expect(screen.getByText("Fuentes")).toBeTruthy();
    expect(screen.getByText("paper.pdf")).toBeTruthy();
    expect(screen.getByText("páginas 2, 5")).toBeTruthy();
  });
});


describe("MessageBubble: el texto se ve como se escribió", () => {
  it.each(["user", "assistant"] as const)("respeta los saltos de línea del mensaje de %s", (role) => {
    render(<MessageBubble message={{ role, content: "uno\ndos" }} index={0} />);

    // Lo de la persona va tal cual; lo de Daimon pasa por el lector de formato, que pone un <br>.
    const text = screen.getByText(/uno\s*dos/);
    expect(role === "user" ? text.closest(".whitespace-pre-wrap") : text.querySelector("br")).not.toBeNull();
  });
});

describe("MessageBubble: la nube es un ícono al pie, no una chapita arriba", () => {
  const CLOUD_MSG = {
    role: "assistant",
    content: "El IVA general es 21 %.",
    timestamp: Date.UTC(2026, 10, 25, 13, 32),
    daimon: { source: "cloud", localModel: "gemma", resolvedModel: "deepseek-flash" },
  } as ChatMessage;

  it("no hay chapita «nube» encima del texto", () => {
    render(<MessageBubble message={CLOUD_MSG} index={0} onRetry={() => {}} />);

    expect(screen.queryByText("nube")).toBeNull();
  });

  it("el ícono va entre rehacer y la hora, con la ruta en el título", () => {
    const { container } = render(<MessageBubble message={CLOUD_MSG} index={0} onRetry={() => {}} />);

    const cloud = screen.getByLabelText(/respondió la nube/i);
    expect(cloud.getAttribute("title")).toContain("deepseek-flash");
    const row = container.querySelector("[data-answer-actions]")!;
    const items = Array.from(row.children);
    const retry = screen.getByTitle("Reintentar esta respuesta");
    const time = row.querySelector("time") ?? items[items.length - 1];
    expect(items.indexOf(cloud)).toBe(items.indexOf(retry) + 1);
    expect(items.indexOf(time as Element)).toBe(items.indexOf(cloud) + 1);
  });

  it("una respuesta local no lleva ícono de nube", () => {
    render(
      <MessageBubble
        message={{ role: "assistant", content: "hola", daimon: { source: "local" } } as ChatMessage}
        index={0}
      />,
    );

    expect(screen.queryByLabelText(/respondió la nube/i)).toBeNull();
  });
});

describe("MessageBubble: reenviar un mensaje editado", () => {
  // 16/12, Lucas: cambió de modelo, editó y reenvió el mismo texto, y no volvía a procesar.
  it("reenvía aunque el texto quede igual (p. ej. tras cambiar de modelo)", () => {
    const onEdit = vi.fn();
    render(<MessageBubble message={{ role: "user", content: "hola", timestamp: 1 }} index={0} onEdit={onEdit} />);
    fireEvent.click(screen.getByTitle(/^Editar/));
    fireEvent.click(screen.getByTitle(/Guardar y reenviar/));
    expect(onEdit).toHaveBeenCalledWith("hola");
  });

  it("vacío no reenvía nada", () => {
    const onEdit = vi.fn();
    render(<MessageBubble message={{ role: "user", content: "hola", timestamp: 1 }} index={0} onEdit={onEdit} />);
    fireEvent.click(screen.getByTitle(/^Editar/));
    fireEvent.change(screen.getByLabelText("Editar mensaje"), { target: { value: "   " } });
    fireEvent.click(screen.getByTitle(/Guardar y reenviar/));
    expect(onEdit).not.toHaveBeenCalled();
  });
});

describe("MessageBubble: leer en voz alta", () => {
  it("una respuesta marcada privada se lee como privada", () => {
    const speak = vi.fn();
    render(
      <AnswerVoiceContext.Provider value={{ speak, stop: vi.fn(), busy: false }}>
        <MessageBubble message={{ ...ASSISTANT_MSG, private: true }} index={0} />
      </AnswerVoiceContext.Provider>,
    );

    fireEvent.click(screen.getByTitle("Leer en voz alta"));

    expect(speak).toHaveBeenCalledWith("una respuesta", { private: true });
  });
});
