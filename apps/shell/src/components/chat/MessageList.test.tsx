// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { MessageList } from "./MessageList";
import type { ChatMessage } from "../../hooks/useChat";

/**
 * `onRate` recibe `index` desde acá — el único lugar que tiene
 * `history` y el índice del map a la vez. Si esta plomería se rompe, el fix de
 * `handleRateMessage` (contexto real, no un placeholder) no sirve de nada: le
 * llegaría el índice equivocado y cortaría la conversación en el lugar
 * incorrecto. Este test cierra el circuito completo: click -> índice correcto.
 */

const HISTORY: ChatMessage[] = [
  { role: "user", content: "primera pregunta" },
  { role: "assistant", content: "primera respuesta" },
  { role: "user", content: "segunda pregunta" },
  { role: "assistant", content: "segunda respuesta" },
];

afterEach(() => cleanup());

describe("MessageList: onRate recibe el índice del mensaje calificado, no siempre el mismo", () => {
  it("califica el PRIMER assistant (índice 1) con su propio índice", async () => {
    const onRate = vi.fn(async () => ({ ok: true }) as const);
    render(
      <MessageList
        history={HISTORY}
        streamingReply=""
        isThinking={false}
        chatError={null}
        thinkingIndicator={null}
        onOpenArtifact={() => {}}
        onRate={onRate}
      />,
    );

    const goodButtons = screen.getAllByTitle("Buena respuesta");
    expect(goodButtons).toHaveLength(2); // los 2 mensajes de assistant
    const [firstGoodButton] = goodButtons;
    if (!firstGoodButton) throw new Error("expected the first 'Buena respuesta' button");
    fireEvent.click(firstGoodButton);

    expect(onRate).toHaveBeenCalledWith(1, "primera respuesta");
  });

  it("califica el SEGUNDO assistant (índice 3) con SU índice, no el del primero", async () => {
    const onRate = vi.fn(async () => ({ ok: true }) as const);
    render(
      <MessageList
        history={HISTORY}
        streamingReply=""
        isThinking={false}
        chatError={null}
        thinkingIndicator={null}
        onOpenArtifact={() => {}}
        onRate={onRate}
      />,
    );

    const secondGoodButton = screen.getAllByTitle("Buena respuesta")[1];
    if (!secondGoodButton) throw new Error("expected a second 'Buena respuesta' button");
    fireEvent.click(secondGoodButton);

    expect(onRate).toHaveBeenCalledWith(3, "segunda respuesta");
    expect(onRate).not.toHaveBeenCalledWith(1, expect.anything());
  });

  it("una respuesta armada con datos privados no ofrece el 👍: no se manda a la memoria", () => {
    const { container } = render(
      <MessageList
        history={[
          { role: "user", content: "¿qué uso?" },
          { role: "assistant", content: "Usás pnpm." },
          { role: "user", content: "¿qué crío?" },
          { role: "assistant", content: "Criás alpacas.", private: true },
        ]}
        streamingReply=""
        isThinking={false}
        chatError={null}
        thinkingIndicator={null}
        onOpenArtifact={() => {}}
        onRate={vi.fn(async () => ({ ok: true }) as const)}
      />,
    );

    expect(screen.getAllByTitle("Buena respuesta")).toHaveLength(1);
    expect(container.querySelectorAll("[data-private]")).toHaveLength(1);
  });

  it("la respuesta que se está escribiendo va marcada como privada hasta que termina", () => {
    const { container } = render(
      <MessageList
        history={[{ role: "user", content: "¿qué crío?" }]}
        streamingReply="Criás alp"
        isThinking={true}
        chatError={null}
        thinkingIndicator={null}
        onOpenArtifact={() => {}}
      />,
    );

    const marked = container.querySelectorAll("[data-private]");
    expect(marked).toHaveLength(1);
    expect(marked[0]!.textContent).toContain("Criás alp");
  });
});

it("un cuadro a medias: el que se está escribiendo se dibuja, el de una respuesta que se paró quedó sin terminar", () => {
  const half = '```cuadro\n{"titulo": "Un embalse", "tipo": "pas';
  const list = (history: ChatMessage[], streamingReply: string) => (
    <MessageList
      history={history}
      streamingReply={streamingReply}
      isThinking={Boolean(streamingReply)}
      chatError={null}
      thinkingIndicator={null}
      onOpenArtifact={() => {}}
    />
  );
  const { rerender } = render(list([{ role: "user", content: "explicame" }], half));
  expect(screen.getByText("Dibujando el cuadro…")).toBeTruthy();

  rerender(list([{ role: "user", content: "explicame" }, { role: "assistant", content: half }], ""));
  expect(screen.queryByText("Dibujando el cuadro…")).toBeNull();
  expect(screen.getByText("El cuadro quedó sin terminar.")).toBeTruthy();
});
