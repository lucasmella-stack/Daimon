// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ChatPanel } from "./ChatPanel";

/**
 * Con el navegador (o la compu, o el agente de código) abierto, lo que se
 * escribe va por el input del chat al panel — ya no hay un segundo input
 * abajo del panel — y el input del chat cambia su texto guía.
 */

vi.mock("./ChatComposer", () => ({
  ChatComposer: (props: {
    draft: string;
    setDraft: (value: string) => void;
    onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
    placeholderOverride?: string;
  }) => (
    <form onSubmit={props.onSubmit}>
      <input
        aria-label="draft"
        placeholder={props.placeholderOverride ?? "Escribe un mensaje..."}
        value={props.draft}
        onChange={(e) => props.setDraft(e.target.value)}
      />
    </form>
  ),
}));

const received: string[] = [];
const browserModels: string[] = [];
vi.mock("./BrowserPanel", () => ({
  BrowserPanel: ({
    goal,
    model,
    onAnswer,
  }: {
    goal?: { text: string; id: number };
    model?: string;
    onAnswer?: (answer: string, model: string | null) => void;
  }) => {
    if (goal && !received.includes(`${goal.id}:${goal.text}`)) received.push(`${goal.id}:${goal.text}`);
    if (model) browserModels.push(model);
    return (
      <div data-testid="browser-panel">
        <button type="button" onClick={() => onAnswer?.("YouTube quedó abierto", "subq-savant-1.4")}>
          terminar
        </button>
      </div>
    );
  },
}));

const computerGoals: string[] = [];
vi.mock("./ComputerPanel", () => ({
  ComputerPanel: ({
    goal,
    onLine,
  }: {
    goal?: { text: string; id: number };
    onLine?: (kind: "daimon" | "error", text: string) => void;
  }) => {
    if (goal && !computerGoals.includes(goal.text)) computerGoals.push(goal.text);
    return (
      <div data-testid="computer-panel">
        <button type="button" onClick={() => onLine?.("daimon", "¿Qué querés que busque?")}>
          hablar
        </button>
      </div>
    );
  },
}));

const programState = vi.hoisted(() => ({ selected: null as string | null }));
vi.mock("../../app/programChoice", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../app/programChoice")>();
  return {
    ...real,
    useInstalledPrograms: () => [{ id: "claude-code", label: "Claude Code" }],
    useProgramSelection: () => [programState.selected, vi.fn()],
    activeProgram: (selected: string | null) => selected,
  };
});

vi.mock("../../hooks/useProviderConnections", () => ({
  useProviderConnections: () => [
    { id: "groq", active: false, api_key_configured: true, default_model: "kimi-k2", chosen_models: [] },
  ],
}));

vi.mock("./agentDispatch", () => ({
  routeMessageToAgent: vi.fn(async (text: string) =>
    text.startsWith("abrí") ? { intent: "browser", goal: text } : null,
  ),
}));

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => cleanup());

const onSend = vi.fn(async () => "");
const PROPS = {
  history: [], streamingReply: "", model: "", models: [], onSelectModel: vi.fn(), modelMode: "local" as const,
  onModeChange: vi.fn(), endpoint: "localhost:8082", voiceMode: false, isThinking: false,
  isSpeaking: false, phase: "idle" as const, phaseLabel: "", turnStartedAt: null,
  bubbleState: "idle" as const, bubbleAmplitude: 0, transcript: "", chatError: null, voiceError: null,
  onSend, onClear: vi.fn(), onToggleVoice: vi.fn(), onCancelSpeech: vi.fn(),
  onDictate: vi.fn(), isDictating: false,
};

function send(text: string) {
  const input = screen.getByLabelText("draft");
  fireEvent.change(input, { target: { value: text } });
  fireEvent.submit(input.closest("form")!);
}

describe("ChatPanel con el navegador abierto", () => {
  it("el input del chat le escribe al navegador y cambia su texto guía", async () => {
    render(<ChatPanel {...PROPS} />);
    send("abrí el diario");
    await screen.findByTestId("browser-panel");
    expect((screen.getByLabelText("draft") as HTMLInputElement).placeholder).toBe("Pedile a Daimon que navegue…");

    send("buscá el clima de hoy");
    await waitFor(() => expect(received.some((r) => r.endsWith(":buscá el clima de hoy"))).toBe(true));
    // No fue al chat: se lo llevó el navegador.
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe("ChatPanel: un intent que no es un panel", () => {
  it("sigue como mensaje de chat en vez de perderse", async () => {
    const { routeMessageToAgent } = await import("./agentDispatch");
    vi.mocked(routeMessageToAgent).mockResolvedValueOnce({ intent: "image", goal: "dibujame un gato" });
    const onSendLocal = vi.fn(async () => "");
    render(<ChatPanel {...PROPS} onSend={onSendLocal} />);
    send("dibujame un gato");
    await waitFor(() => expect(onSendLocal).toHaveBeenCalledWith("dibujame un gato"));
  });
});

describe("ChatPanel: buscar en internet con las manos prendidas", () => {
  const SEARCH = "buscá en internet el precio del dólar hoy";

  it("la búsqueda va al panel de la compu, no al navegador de Daimon ni al chat", async () => {
    const { routeMessageToAgent } = await import("./agentDispatch");
    vi.mocked(routeMessageToAgent).mockClear();
    const onSendLocal = vi.fn(async () => "");
    render(<ChatPanel {...PROPS} onSend={onSendLocal} handsOn />);
    send(SEARCH);
    await screen.findByTestId("computer-panel");
    expect(computerGoals).toContain(SEARCH);
    expect(screen.queryByTestId("browser-panel")).toBeNull();
    expect(routeMessageToAgent).not.toHaveBeenCalled();
    expect(onSendLocal).not.toHaveBeenCalled();
  });

  it("con las manos apagadas sigue como hoy: pasa por el ruteo", async () => {
    const { routeMessageToAgent } = await import("./agentDispatch");
    vi.mocked(routeMessageToAgent).mockClear();
    vi.mocked(routeMessageToAgent).mockResolvedValueOnce({ intent: "browser", goal: SEARCH });
    render(<ChatPanel {...PROPS} />);
    send(SEARCH);
    await screen.findByTestId("browser-panel");
    expect(screen.queryByTestId("computer-panel")).toBeNull();
    expect(routeMessageToAgent).toHaveBeenCalledWith(SEARCH);
  });

  it("con las manos prendidas, lo que no es buscar en internet sigue por el ruteo", async () => {
    const { routeMessageToAgent } = await import("./agentDispatch");
    vi.mocked(routeMessageToAgent).mockClear();
    const onSendLocal = vi.fn(async () => "");
    render(<ChatPanel {...PROPS} onSend={onSendLocal} handsOn />);
    send("cerrá esta pestaña");
    await waitFor(() => expect(onSendLocal).toHaveBeenCalledWith("cerrá esta pestaña"));
    expect(screen.queryByTestId("computer-panel")).toBeNull();
  });
});

describe("ChatPanel: el navegador usa el modelo elegido (20/12)", () => {
  const SEARCH = "buscá en internet la capital de Australia";

  it("con un modelo de la nube elegido, el navegador lo maneja ese modelo", async () => {
    const { routeMessageToAgent } = await import("./agentDispatch");
    vi.mocked(routeMessageToAgent).mockResolvedValueOnce({ intent: "browser", goal: SEARCH });
    browserModels.length = 0;
    render(<ChatPanel {...PROPS} modelMode="cloud" remoteReady selectedCloudModelId="kimi-k2" />);
    send(SEARCH);
    await screen.findByTestId("browser-panel");
    expect(browserModels).toContain("connection:groq");
  });

  it("con Claude elegido, la búsqueda la hace Claude en el chat, no el navegador de Daimon", async () => {
    const { routeMessageToAgent } = await import("./agentDispatch");
    vi.mocked(routeMessageToAgent).mockClear();
    vi.mocked(routeMessageToAgent).mockResolvedValue({ intent: "browser", goal: SEARCH });
    programState.selected = "claude-code";
    const onSendLocal = vi.fn(async () => "");
    try {
      render(<ChatPanel {...PROPS} onSend={onSendLocal} />);
      send(SEARCH);
      await waitFor(() => expect(onSendLocal).toHaveBeenCalledWith(SEARCH));
      expect(screen.queryByTestId("browser-panel")).toBeNull();
    } finally {
      programState.selected = null;
      vi.mocked(routeMessageToAgent).mockImplementation(async (text: string) =>
        text.startsWith("abrí") ? { intent: "browser", goal: text } : null,
      );
    }
  });
});

describe("ChatPanel: lo que hace el navegador queda en la charla (20/12)", () => {
  it("el pedido y la respuesta del navegador aparecen como mensajes", async () => {
    const onPanelMessage = vi.fn();
    render(<ChatPanel {...PROPS} onPanelMessage={onPanelMessage} />);
    send("abrí youtube");
    await screen.findByTestId("browser-panel");
    expect(onPanelMessage).toHaveBeenCalledWith("user", "abrí youtube");
    fireEvent.click(screen.getByText("terminar"));
    expect(onPanelMessage).toHaveBeenCalledWith("assistant", "YouTube quedó abierto");

    send("buscá el clima");
    expect(onPanelMessage).toHaveBeenCalledWith("user", "buscá el clima");
  });

  it("con Claude elegido, «abrí youtube» abre el navegador y dice qué modelo lo manejó", async () => {
    programState.selected = "claude-code";
    const onPanelMessage = vi.fn();
    try {
      render(<ChatPanel {...PROPS} onPanelMessage={onPanelMessage} />);
      send("abrí youtube");
      await screen.findByTestId("browser-panel");
      fireEvent.click(screen.getByText("terminar"));
      const [, said] = onPanelMessage.mock.calls.find(([role]) => role === "assistant")!;
      expect(said).toContain("YouTube quedó abierto");
      expect(said).toContain("subq-savant-1.4");
    } finally {
      programState.selected = null;
    }
  });
});

describe("ChatPanel: lo que hace la compu queda en la charla (20/12)", () => {
  it("el pedido y lo que dice Daimon van a la charla", async () => {
    const onPanelMessage = vi.fn();
    render(<ChatPanel {...PROPS} onPanelMessage={onPanelMessage} handsOn />);
    send("buscá en internet el precio del dólar hoy");
    await screen.findByTestId("computer-panel");
    expect(onPanelMessage).toHaveBeenCalledWith("user", "buscá en internet el precio del dólar hoy");
    fireEvent.click(screen.getByText("hablar"));
    expect(onPanelMessage).toHaveBeenCalledWith("assistant", "¿Qué querés que busque?");

    send("el dólar blue");
    expect(onPanelMessage).toHaveBeenCalledWith("user", "el dólar blue");
  });
});
