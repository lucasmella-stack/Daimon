// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { useConversationLifecycle } from "./useConversationLifecycle";
import type { ChatHookResult, ChatMessage } from "./useChat";
import type { UseChatHistoryResult } from "./useChatHistory";
import type { RunTurn } from "./useVoiceOrchestration";
import { createLiveFrameStore } from "../app/shell/liveScreenFrame";
import type { PhotoAttachment } from "../app/photoAttachment";
import { getActiveProject, setActiveProject } from "../app/chat/activeProject";
import { logger } from "../app/logger";

/**
 * `handleRateMessage` mandaba SIEMPRE `messages: [{role:"user", content:"rating"}]`
 * — un placeholder fijo, no la conversación real: el 👍 se guardaba sin la
 * pregunta ni el resto del intercambio. Este archivo prueba que ahora manda el
 * historial DE VERDAD, cortado hasta el mensaje calificado, a `/v1/chat/remember`
 * (el modo Sensei, que antes recibía el 👍/👎, se retiró el 27/9/2026).
 */

function jsonOk(body: unknown = {}): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function mockFetch(): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => jsonOk({ remembered: true }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function lastRequest(fetchMock: ReturnType<typeof vi.fn>): { url: string; body: Record<string, unknown> } {
  const [url, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as [string, RequestInit];
  return { url, body: JSON.parse(init.body as string) };
}

const HISTORY: ChatMessage[] = [
  { role: "user", content: "¿cómo reinicio el server?" },
  { role: "assistant", content: "Con reboot." },
  { role: "user", content: "¿y si no anda?" },
  { role: "assistant", content: "Probá sudo reboot." },
];

function buildLifecycle(history: ChatMessage[], photos = new Map<ChatMessage, PhotoAttachment>()) {
  const loadHistory = vi.fn();
  const chat = {
    history,
    loadHistory,
    photoOf: (message: ChatMessage) => photos.get(message),
    baseUrl: "http://127.0.0.1:8080/v1",
  } as unknown as ChatHookResult;

  const chatHistory = {
    activeConversationId: null,
    createConversation: vi.fn(() => "conv-1"),
    saveConversation: vi.fn(),
  } as unknown as UseChatHistoryResult;

  const runTurn: RunTurn = vi.fn(async () => "");

  const { result } = renderHook(() =>
    useConversationLifecycle({
      chat,
      chatHistory,
      runTurn,
      voiceIsListening: false,
      resetUtteranceGate: vi.fn(),
      setActiveView: vi.fn(),
      authSession: null,
      liveFrames: createLiveFrameStore(),
    }),
  );

  return { result, chat, loadHistory, runTurn };
}

describe("handleRateMessage manda el contexto REAL, no un placeholder", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("corta el historial hasta el mensaje calificado, no manda un string fijo", async () => {
    const fetchMock = mockFetch();
    const { result } = buildLifecycle(HISTORY);

    await expect(result.current.handleRateMessage(1, "Con reboot.")).resolves.toEqual({ ok: true });

    const { url, body } = lastRequest(fetchMock);
    expect(url).toMatch(/\/v1\/chat\/remember$/);
    // Antes: [{role:"user", content:"rating"}] SIEMPRE, sin importar qué se calificó.
    expect(body).toEqual({
      messages: [
        { role: "user", content: "¿cómo reinicio el server?" },
        { role: "assistant", content: "Con reboot." },
      ],
      content: "Con reboot.",
      private: false,
    });
  });

  it("el 👍 le dice al host cuándo la respuesta es privada", async () => {
    const fetchMock = mockFetch();
    const { result } = buildLifecycle([
      { role: "user", content: "¿qué uso?" },
      { role: "assistant", content: "Usás pnpm." },
      { role: "user", content: "¿qué crío?" },
      { role: "assistant", content: "Criás alpacas.", private: true },
    ]);

    await result.current.handleRateMessage(1, "Usás pnpm.");
    expect(lastRequest(fetchMock).body.private).toBe(false);

    await result.current.handleRateMessage(3, "Criás alpacas.");
    expect(lastRequest(fetchMock).body.private).toBe(true);
  });

  it("un índice distinto manda un contexto distinto (no un string fijo repetido)", async () => {
    const fetchMock = mockFetch();
    const { result } = buildLifecycle(HISTORY);

    await result.current.handleRateMessage(3, "Probá sudo reboot.");

    const { body } = lastRequest(fetchMock);
    expect(body.messages).toEqual(HISTORY);
  });

  it("un fetch fallido NO se traga en silencio: el botón recibe el error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 503 }) as Response),
    );

    const { result } = buildLifecycle(HISTORY);
    await expect(result.current.handleRateMessage(1, "Con reboot.")).resolves.toEqual({
      ok: false,
      reason: "error",
    });
  });

  it("un 200 con misMEM sin configurar no se pinta como guardado", async () => {
    // El host contesta 200 `{"remembered": false}` cuando misMEM no está
    // configurado: no guardó nada, así que el botón tiene que decirlo.
    vi.stubGlobal("fetch", vi.fn(async () => jsonOk({ remembered: false })));
    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => undefined);

    const { result } = buildLifecycle(HISTORY);
    await expect(result.current.handleRateMessage(1, "Con reboot.")).resolves.toEqual({
      ok: false,
      reason: "error",
    });
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

describe("cambiar de conversación descarta lo señalado", () => {
  it("abrir otra conversación: el próximo mensaje no lleva la pantalla de la anterior", async () => {
    const liveFrames = createLiveFrameStore();
    liveFrames.point("PANTALLA-VIEJA");
    const chat = { history: [], loadHistory: vi.fn(), clear: vi.fn(), baseUrl: "" } as unknown as ChatHookResult;
    const chatHistory = {
      activeConversationId: "a",
      conversations: [],
      getMessages: vi.fn(() => []),
      switchTo: vi.fn(),
      saveConversation: vi.fn(),
      createConversation: vi.fn(() => "b"),
      deleteConversation: vi.fn(),
      startNewConversation: vi.fn(),
    } as unknown as UseChatHistoryResult;
    const { result } = renderHook(() =>
      useConversationLifecycle({
        chat,
        chatHistory,
        runTurn: vi.fn(async () => ""),
        voiceIsListening: false,
        resetUtteranceGate: vi.fn(),
        setActiveView: vi.fn(),
        authSession: null,
        liveFrames,
      }),
    );
    act(() => result.current.handleSelectConversation("b"));
    expect(liveFrames.fresh()).toBeNull();
  });
});


describe("Reintentar rehace la última vuelta, no la repite abajo", () => {
  const history: ChatMessage[] = [
    { role: "user", content: "primera" },
    { role: "assistant", content: "respuesta uno" },
    { role: "user", content: "segunda" },
    { role: "assistant", content: "respuesta dos" },
  ];

  it("saca la última pregunta y su respuesta antes de volver a mandarla", () => {
    const { result, loadHistory, runTurn } = buildLifecycle(history);

    act(() => result.current.handleRetryLastTurn());

    expect(loadHistory).toHaveBeenCalledWith(history.slice(0, 2));
    expect(runTurn).toHaveBeenCalledWith("segunda", { resumeListening: false });
  });

  it("también rehace una vuelta cortada, que quedó sin respuesta", () => {
    const cut = history.slice(0, 3);
    const { result, loadHistory, runTurn } = buildLifecycle(cut);

    act(() => result.current.handleRetryLastTurn());

    expect(loadHistory).toHaveBeenCalledWith(history.slice(0, 2));
    expect(runTurn).toHaveBeenCalledWith("segunda", { resumeListening: false });
  });

  it("reintentar o editar una pregunta con foto la vuelve a mandar: sin ella contestaba a ciegas", () => {
    const image = { base64: "FOTO", mime: "image/jpeg" };
    const { result, runTurn } = buildLifecycle(history, new Map([[history[2]!, image]]));

    act(() => result.current.handleRetryLastTurn());
    act(() => result.current.handleEditMessage(2, "segunda, mejor"));

    expect(runTurn).toHaveBeenNthCalledWith(1, "segunda", { resumeListening: false, image });
    expect(runTurn).toHaveBeenNthCalledWith(2, "segunda, mejor", { resumeListening: false, image });
  });

  it("sin nada que reintentar no toca el historial", () => {
    const { result, loadHistory, runTurn } = buildLifecycle([{ role: "assistant", content: "hola" }]);

    act(() => result.current.handleRetryLastTurn());

    expect(loadHistory).not.toHaveBeenCalled();
    expect(runTurn).not.toHaveBeenCalled();
  });
});

describe("cambiar de sesión desde el Editor", () => {
  afterEach(() => setActiveProject(null));

  it("trae el proyecto de esa conversación: si no, la siguiente respuesta citaba el de la anterior", () => {
    setActiveProject({ id: "anterior", name: "Anterior" });
    const chat = { history: [], loadHistory: vi.fn(), clear: vi.fn(), baseUrl: "" } as unknown as ChatHookResult;
    const chatHistory = {
      activeConversationId: "a",
      conversations: [{ id: "b", projectId: "tesis" }, { id: "c", projectId: null }],
      getMessages: vi.fn(() => []),
      switchTo: vi.fn(),
    } as unknown as UseChatHistoryResult;
    const setActiveView = vi.fn();
    const { result } = renderHook(() =>
      useConversationLifecycle({
        chat,
        chatHistory,
        runTurn: vi.fn(async () => ""),
        voiceIsListening: false,
        resetUtteranceGate: vi.fn(),
        setActiveView,
        authSession: null,
        liveFrames: createLiveFrameStore(),
      }),
    );

    act(() => result.current.handleSelectSessionInEditor("b"));
    expect(getActiveProject()?.id).toBe("tesis");
    act(() => result.current.handleSelectSessionInEditor("c"));
    expect(getActiveProject()).toBeNull();
    expect(setActiveView).not.toHaveBeenCalled();
  });
});
