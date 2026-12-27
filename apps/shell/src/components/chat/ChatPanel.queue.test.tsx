// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { QueuedMessage } from "../../hooks/useMessageQueue";
import { ChatPanel, type WorkMode } from "./ChatPanel";

/**
 * «si está pensando o escribiendo no puedo mandarle otro mensaje… que quede pending como
 * en Claude». Lo que se escribe mientras piensa (Chat) o trabaja (Work) espera en cola y sale solo.
 * El compositor va simplificado, como en ChatPanel.test.tsx: acá importa lo que hace el panel.
 */

vi.mock("./agentDispatch", () => ({ routeMessageToAgent: vi.fn(async () => null) }));

vi.mock("./ChatComposer", () => ({
  ChatComposer: (props: {
    draft: string;
    setDraft: (value: string) => void;
    onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
    queued?: readonly QueuedMessage[];
    onRemoveQueued?: (id: string) => void;
    onEditQueued?: (id: string) => void;
  }) => (
    <form onSubmit={props.onSubmit}>
      <ul aria-label="cola">
        {(props.queued ?? []).map((item) => (
          <li key={item.id}>
            {item.text}
            <button type="button" onClick={() => props.onRemoveQueued?.(item.id)}>
              quitar {item.text}
            </button>
            <button type="button" onClick={() => props.onEditQueued?.(item.id)}>
              corregir {item.text}
            </button>
          </li>
        ))}
      </ul>
      <input aria-label="draft" value={props.draft} onChange={(e) => props.setDraft(e.target.value)} />
      <button type="submit">Enviar</button>
    </form>
  ),
}));

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

const BASE = {
  history: [{ role: "user" as const, content: "hola" }],
  streamingReply: "",
  model: "",
  models: [],
  onSelectModel: vi.fn(),
  modelMode: "local" as const,
  onModeChange: vi.fn(),
  endpoint: "localhost:8082",
  voiceMode: false,
  isSpeaking: false,
  phase: "idle" as const,
  phaseLabel: "",
  turnStartedAt: null,
  bubbleState: "idle" as const,
  bubbleAmplitude: 0,
  transcript: "",
  chatError: null,
  voiceError: null,
  onToggleVoice: vi.fn(),
  onCancelSpeech: vi.fn(),
  onDictate: vi.fn(),
  isDictating: false,
};

function write(text: string) {
  fireEvent.change(screen.getByLabelText("draft"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
}

const queued = () => [...screen.getByRole("list", { name: "cola" }).querySelectorAll("li")].map((li) => li.firstChild?.textContent);

describe("ChatPanel: mensajes en cola mientras piensa", () => {
  it("Chat: mientras piensa no se corta la respuesta; el mensaje espera y sale al terminar", async () => {
    const onSend = vi.fn(async () => "");
    const view = render(<ChatPanel {...BASE} isThinking onSend={onSend} />);
    write("y además esto");
    expect(onSend).not.toHaveBeenCalled();
    expect(queued()).toEqual(["y además esto"]);
    expect((screen.getByLabelText("draft") as HTMLInputElement).value).toBe("");

    await act(async () => view.rerender(<ChatPanel {...BASE} isThinking={false} onSend={onSend} />));
    expect(onSend).toHaveBeenCalledWith("y además esto");
    expect(queued()).toEqual([]);
  });

  it("Chat libre: sale en el momento, sin pasar por la cola", async () => {
    const onSend = vi.fn(async () => "");
    render(<ChatPanel {...BASE} isThinking={false} onSend={onSend} />);
    await act(async () => write("hola de nuevo"));
    expect(onSend).toHaveBeenCalledWith("hola de nuevo");
    expect(queued()).toEqual([]);
  });

  it("Work: con una tarea corriendo, el pedido espera y arranca cuando termina", async () => {
    const onStartWork = vi.fn(async () => undefined);
    const running = { id: "r1", objective: "a", status: "running", tasks: [] } as unknown as NonNullable<WorkMode["activeRun"]>;
    const work = (activeRun: WorkMode["activeRun"]): WorkMode => ({
      mode: "work",
      onModeChange: vi.fn(),
      folder: "/home/ana/x",
      onPickFolder: vi.fn(),
      onStartWork,
      activeRun,
      phaseLabel: "",
      pendingApprovals: [],
      artifacts: [],
      runTasks: [],
      intentOverride: null,
      onIntentOverride: vi.fn(),
      onRunCommand: vi.fn(async () => ""),
    });
    const view = render(<ChatPanel {...BASE} isThinking={false} onSend={vi.fn(async () => "")} work={work(running)} />);
    write("después, el README");
    expect(onStartWork).not.toHaveBeenCalled();
    expect(queued()).toEqual(["después, el README"]);

    const done = { ...running, status: "completed" } as NonNullable<WorkMode["activeRun"]>;
    await act(async () =>
      view.rerender(<ChatPanel {...BASE} isThinking={false} onSend={vi.fn(async () => "")} work={work(done)} />),
    );
    expect(onStartWork).toHaveBeenCalledWith("después, el README", "/home/ana/x", expect.anything());
  });

  it("se puede quitar uno de la cola, o volverlo a la caja para corregirlo", async () => {
    const onSend = vi.fn(async () => "");
    const view = render(<ChatPanel {...BASE} isThinking onSend={onSend} />);
    write("uno");
    write("dos");
    fireEvent.click(screen.getByRole("button", { name: "quitar uno" }));
    fireEvent.click(screen.getByRole("button", { name: "corregir dos" }));
    expect(queued()).toEqual([]);
    expect((screen.getByLabelText("draft") as HTMLInputElement).value).toBe("dos");
    await act(async () => view.rerender(<ChatPanel {...BASE} isThinking={false} onSend={onSend} />));
    expect(onSend).not.toHaveBeenCalled();
  });

  it("al cambiar de chat, lo que esperaba vuelve a la caja sin perderse ni pisar lo que se está escribiendo", async () => {
    const onSend = vi.fn(async () => "");
    const view = render(<ChatPanel {...BASE} isThinking onSend={onSend} threadEpoch={1} />);
    write("lo que esperaba");
    fireEvent.change(screen.getByLabelText("draft"), { target: { value: "lo nuevo" } });
    await act(async () => view.rerender(<ChatPanel {...BASE} isThinking={false} onSend={onSend} threadEpoch={2} />));
    expect(onSend).not.toHaveBeenCalled();
    const draft = (screen.getByLabelText("draft") as HTMLInputElement).value;
    expect(draft).toContain("lo que esperaba");
    expect(draft).toContain("lo nuevo");
  });

  it("si un mensaje de la cola no sale, vuelve a la caja junto con lo que se estaba escribiendo", async () => {
    const onSend = vi.fn(async () => {
      throw new Error("sin conexión");
    });
    const view = render(<ChatPanel {...BASE} isThinking onSend={onSend} />);
    write("no salió");
    fireEvent.change(screen.getByLabelText("draft"), { target: { value: "lo nuevo" } });
    await act(async () => view.rerender(<ChatPanel {...BASE} isThinking={false} onSend={onSend} />));
    expect(onSend).toHaveBeenCalledTimes(1);
    const draft = (screen.getByLabelText("draft") as HTMLInputElement).value;
    expect(draft).toContain("no salió");
    expect(draft).toContain("lo nuevo");
  });
});
