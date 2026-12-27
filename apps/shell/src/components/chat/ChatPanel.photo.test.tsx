// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { PhotoAttachment } from "../../app/photoAttachment";
import { ChatPanel } from "./ChatPanel";

/**
 * La foto del chat, como en Claude: «Foto» la deja en el input, se puede
 * marcar, y sale con el mensaje. Antes se mandaba en el acto con «Mirá esta foto».
 */

vi.mock("./ChatComposer", () => ({
  ChatComposer: (props: {
    draft: string;
    setDraft: (value: string) => void;
    onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
    creationMenu: React.ReactNode;
    photo?: PhotoAttachment | null;
    onEditPhoto?: () => void;
    onRemovePhoto?: () => void;
    onPastePhoto?: (file: File) => void;
  }) => (
    <form onSubmit={props.onSubmit}>
      <input aria-label="draft" value={props.draft} onChange={(e) => props.setDraft(e.target.value)} />
      {props.creationMenu}
      <span data-testid="photo">{props.photo ? `${props.photo.mime}:${props.photo.base64}` : ""}</span>
      <button type="button" onClick={props.onEditPhoto}>editar foto</button>
      <button type="button" onClick={props.onRemovePhoto}>quitar foto</button>
      <button
        type="button"
        onClick={() => props.onPastePhoto?.(new File([new Uint8Array([65, 66, 67])], "pegada.png", { type: "image/png" }))}
      >
        pegar
      </button>
      <button type="submit">Enviar</button>
    </form>
  ),
}));

vi.mock("./CreationMenu", () => ({
  CreationMenu: (props: { onCapturePhoto: () => void }) => (
    <button type="button" onClick={props.onCapturePhoto}>
      Foto
    </button>
  ),
}));

vi.mock("../../app/nativeCamera", () => ({
  capturePhoto: vi.fn(async () => ({ base64: "Rk9UTw", mime: "image/png" })),
}));

vi.mock("../markup/MarkupEditor", () => ({
  MarkupEditor: (props: { onSave: (image: PhotoAttachment) => void }) => (
    <button type="button" onClick={() => props.onSave({ base64: "TUFSQ0FEQQ", mime: "image/jpeg" })}>
      guardar marcas
    </button>
  ),
}));

vi.mock("./agentDispatch", () => ({ routeMessageToAgent: vi.fn(async () => null) }));

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

function props(onSend = vi.fn(async (_text: string, _photo?: PhotoAttachment) => "")) {
  return {
    history: [], streamingReply: "", model: "", models: [], onSelectModel: vi.fn(), modelMode: "local" as const,
    onModeChange: vi.fn(), endpoint: "localhost:8082", voiceMode: false, isThinking: false,
    isSpeaking: false, phase: "idle" as const, phaseLabel: "", turnStartedAt: null,
    bubbleState: "idle" as const, bubbleAmplitude: 0, transcript: "", chatError: null, voiceError: null,
    onSend, onClear: vi.fn(), onToggleVoice: vi.fn(), onCancelSpeech: vi.fn(),
    onDictate: vi.fn(), isDictating: false,
  };
}

const photo = () => screen.getByTestId("photo").textContent;

async function attach() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Foto" }));
  });
  await waitFor(() => expect(photo()).toBe("image/png:Rk9UTw"));
}

function submit(text: string) {
  fireEvent.change(screen.getByLabelText("draft"), { target: { value: text } });
  fireEvent.submit(screen.getByLabelText("draft").closest("form")!);
}

describe("ChatPanel: la foto adjunta", () => {
  it("«Foto» la deja en el input sin mandar nada, y sale con el mensaje", async () => {
    const p = props();
    render(<ChatPanel {...p} />);
    await attach();
    expect(p.onSend).not.toHaveBeenCalled();

    submit("¿qué es esto?");
    await waitFor(() => expect(p.onSend).toHaveBeenCalledWith("¿qué es esto?", { base64: "Rk9UTw", mime: "image/png" }));
    expect(photo()).toBe("");
  });

  it("con sólo la foto, el mensaje es «Mirá esta foto»", async () => {
    const p = props();
    render(<ChatPanel {...p} />);
    await attach();
    submit("");
    await waitFor(() => expect(p.onSend).toHaveBeenCalledWith("Mirá esta foto", { base64: "Rk9UTw", mime: "image/png" }));
  });

  it("lo marcado reemplaza la foto que se manda", async () => {
    const p = props();
    render(<ChatPanel {...p} />);
    await attach();
    fireEvent.click(screen.getByRole("button", { name: "editar foto" }));
    fireEvent.click(screen.getByRole("button", { name: "guardar marcas" }));
    expect(photo()).toBe("image/jpeg:TUFSQ0FEQQ");
    expect(screen.queryByRole("button", { name: "guardar marcas" })).toBeNull();
  });

  it("si el envío falla, vuelven el texto y la foto", async () => {
    const p = props(vi.fn(async () => {
      throw new Error("sin red");
    }));
    render(<ChatPanel {...p} />);
    await attach();
    submit("mirá");
    await waitFor(() => expect(p.onSend).toHaveBeenCalled());
    await waitFor(() => expect(photo()).toBe("image/png:Rk9UTw"));
    expect((screen.getByLabelText("draft") as HTMLInputElement).value).toBe("mirá");
  });

  it("pegar una imagen la adjunta, y quitarla la saca", async () => {
    render(<ChatPanel {...props()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "pegar" }));
    });
    await waitFor(() => expect(photo()).toBe("image/png:QUJD"));
    fireEvent.click(screen.getByRole("button", { name: "quitar foto" }));
    expect(photo()).toBe("");
  });

  it("en Work la foto va con el pedido: el equipo la recibe", async () => {
    const onStartWork = vi.fn(async () => undefined);
    const p = props();
    const work = {
      mode: "work" as const, onModeChange: vi.fn(), folder: "/tmp/repo", onPickFolder: vi.fn(), onStartWork,
      activeRun: null, phaseLabel: "", pendingApprovals: [], artifacts: [], runTasks: [], intentOverride: null,
      onIntentOverride: vi.fn(), onRunCommand: vi.fn(async () => ""),
    };
    render(<ChatPanel {...p} work={work} />);
    await attach();
    submit("arreglá esto");
    await waitFor(() =>
      expect(onStartWork).toHaveBeenCalledWith("arreglá esto", "/tmp/repo", expect.anything(), {
        base64: "Rk9UTw",
        mime: "image/png",
      }),
    );
    expect(screen.queryByText(/La foto va por Chat/)).toBeNull();
    expect(p.onSend).not.toHaveBeenCalled();
    expect(photo()).toBe("");
  });

  it("en Work, si el pedido no sale, la foto y el texto vuelven a la caja", async () => {
    const onStartWork = vi.fn(async () => {
      throw new Error("se cayó el host");
    });
    const work = {
      mode: "work" as const, onModeChange: vi.fn(), folder: "/tmp/repo", onPickFolder: vi.fn(), onStartWork,
      activeRun: null, phaseLabel: "", pendingApprovals: [], artifacts: [], runTasks: [], intentOverride: null,
      onIntentOverride: vi.fn(), onRunCommand: vi.fn(async () => ""),
    };
    render(<ChatPanel {...props()} work={work} />);
    await attach();
    submit("arreglá esto");
    expect(await screen.findByText(/se cayó el host/)).toBeTruthy();
    expect(photo()).toBe("image/png:Rk9UTw");
    expect((screen.getByLabelText("draft") as HTMLInputElement).value).toBe("arreglá esto");
  });

  it("en Work, «conectá la API…» va a la Charla con su foto, no al equipo (16/12)", async () => {
    const onStartWork = vi.fn(async () => undefined);
    const p = props();
    const work = {
      mode: "work" as const, onModeChange: vi.fn(), folder: "/home/ana/Descargas", onPickFolder: vi.fn(), onStartWork,
      activeRun: null, phaseLabel: "", pendingApprovals: [], artifacts: [], runTasks: [], intentOverride: null,
      onIntentOverride: vi.fn(), onRunCommand: vi.fn(async () => ""),
    };
    render(<ChatPanel {...p} work={work} />);
    await attach();
    submit("conecta la api de aimlapi porfa");
    await waitFor(() =>
      expect(p.onSend).toHaveBeenCalledWith("conecta la api de aimlapi porfa", { base64: "Rk9UTw", mime: "image/png" }),
    );
    expect(onStartWork).not.toHaveBeenCalled();
    expect(await screen.findByText(/lo hace la Charla/)).toBeTruthy();
  });

  it("una foto en Chat mientras piensa espera en cola, no corta la respuesta (16/12)", async () => {
    const p = props();
    const view = render(<ChatPanel {...p} isThinking />);
    await attach();
    submit("¿y esto qué es?");
    await act(async () => {});
    expect(p.onSend).not.toHaveBeenCalled();
    view.rerender(<ChatPanel {...p} isThinking={false} />);
    await waitFor(() =>
      expect(p.onSend).toHaveBeenCalledWith("¿y esto qué es?", { base64: "Rk9UTw", mime: "image/png" }),
    );
  });
});
