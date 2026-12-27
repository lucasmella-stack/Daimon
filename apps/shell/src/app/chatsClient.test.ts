import { describe, expect, it, vi } from "vitest";

import {
  applyChatTurnEvent,
  ChatNotFound,
  followsBottom,
  chatToOpen,
  createChatsClient,
  type ChatSummary,
  type ChatTurnEvent,
  type ChatView,
} from "@daimon/core";

function streamOf(...chunks: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
  );
}

function client(respond: (url: string, init?: RequestInit) => Response) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => respond(url, init));
  return { fetch, chats: createChatsClient({ baseUrl: "http://pc:8190", headers: () => ({ Authorization: "Bearer t" }), fetch }) };
}

describe("createChatsClient", () => {
  it("lista las charlas del host con la llave del teléfono", async () => {
    const { fetch, chats } = client(() => Response.json({ chats: [{ id: "chat_1", title: "Viaje" }] }));

    expect(await chats.fetchChats()).toEqual([{ id: "chat_1", title: "Viaje" }]);
    expect(fetch).toHaveBeenCalledWith("http://pc:8190/v1/chats", { headers: { Authorization: "Bearer t" } });
  });

  it("una charla que no existe lanza ChatNotFound; otra falla, el motivo del host", async () => {
    const { chats } = client((url) =>
      url.endsWith("chat_x") ? new Response(null, { status: 404 }) : Response.json({ detail: "Se cayó" }, { status: 500 }),
    );

    await expect(chats.fetchChat("chat_x")).rejects.toBeInstanceOf(ChatNotFound);
    await expect(chats.fetchChat("chat_y")).rejects.toThrow("Se cayó");
  });

  it("manda el mensaje con el system y transmite el turno en orden", async () => {
    const { fetch, chats } = client(() =>
      streamOf(
        'data: {"type": "user", "message": {"id": "m1"}}\n\n',
        'data: {"type": "delta", "text": "Ho"}\n\ndata: {"type": "delta", "text": "la"}\n\n',
        'data: {"type": "done", "message": {"id": "m2"}}\n\n',
      ),
    );
    const events: ChatTurnEvent[] = [];

    await chats.sendMessage("chat_1", "hola", (event) => events.push(event), { system: "Me llamo Daimon." });

    expect(events.map((event) => event.type)).toEqual(["user", "delta", "delta", "done"]);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("http://pc:8190/v1/chats/chat_1/messages");
    expect(JSON.parse(String(init?.body))).toEqual({ text: "hola", system: "Me llamo Daimon." });
    expect(init?.headers).toEqual({ "Content-Type": "application/json", Authorization: "Bearer t" });
  });

  it("la foto, el modelo y el esfuerzo viajan en el cuerpo; sin nada, sólo el texto", async () => {
    const { fetch, chats } = client(() => streamOf('data: {"type": "done", "message": {"id": "m2"}}\n\n'));
    await chats.sendMessage("chat_1", "¿qué es?", () => {}, {
      image: "data:image/png;base64,AAAA",
      model: "cloud:deepseek-v4-flash",
      effort: "high",
    });
    await chats.sendMessage("chat_1", "hola", () => {});
    // Un esfuerzo sin modelo no viaja: el host no sabría de qué modelo es.
    await chats.sendMessage("chat_1", "hola", () => {}, { effort: "high", image: null });
    expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body))).toEqual({
      text: "¿qué es?",
      image: "data:image/png;base64,AAAA",
      model: "cloud:deepseek-v4-flash",
      effort: "high",
    });
    expect(JSON.parse(String(fetch.mock.calls[1]![1]?.body))).toEqual({ text: "hola" });
    expect(JSON.parse(String(fetch.mock.calls[2]![1]?.body))).toEqual({ text: "hola" });
  });

  it("los modelos de la charla salen de /v1/chats/models", async () => {
    const catalog = { local: { ref: "local", model: "daimon-charla", provider: null, variants: [] }, cloud: [], cloud_default: null };
    const { fetch, chats } = client(() => Response.json(catalog));
    expect(await chats.fetchModels()).toEqual(catalog);
    expect(fetch.mock.calls[0]![0]).toBe("http://pc:8190/v1/chats/models");
  });

  it("si la charla está ocupada, el 409 se lanza con su motivo y no se lee nada", async () => {
    const { chats } = client(() => Response.json({ detail: "Todavía está contestando." }, { status: 409 }));
    const onEvent = vi.fn();

    await expect(chats.sendMessage("chat_1", "hola", onEvent)).rejects.toThrow("Todavía está contestando.");
    expect(onEvent).not.toHaveBeenCalled();
  });

  it("crea y borra con el método que corresponde", async () => {
    const { fetch, chats } = client(() => Response.json({ id: "chat_2" }));

    await chats.createChat();
    await chats.deleteChat("chat 2");

    expect(fetch.mock.calls.map(([url, init]) => [init?.method, url])).toEqual([
      ["POST", "http://pc:8190/v1/chats"],
      ["DELETE", "http://pc:8190/v1/chats/chat%202"],
    ]);
  });
});

describe("reintentar y el pulgar", () => {
  it("reintentar va a /retry con el modelo y transmite el turno", async () => {
    const { fetch, chats } = client(() => streamOf('data: {"type": "done", "message": {"id": "m2"}}\n\n'));
    const events: ChatTurnEvent[] = [];
    await chats.retry("chat_1", (event) => events.push(event), { model: "local", system: "Soy Daimon." });
    expect(fetch.mock.calls[0]![0]).toBe("http://pc:8190/v1/chats/chat_1/retry");
    expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body))).toEqual({ model: "local", system: "Soy Daimon." });
    expect(events.map((e) => e.type)).toEqual(["done"]);
  });

  it("el pulgar dice si quedó guardado; un error del host se lanza", async () => {
    const ok = client(() => Response.json({ remembered: true }));
    expect(await ok.chats.remember("chat_1", "m2")).toBe(true);
    expect(ok.fetch.mock.calls[0]![0]).toBe("http://pc:8190/v1/chats/chat_1/messages/m2/remember");
    const privada = client(() => Response.json({ remembered: false }));
    expect(await privada.chats.remember("chat_1", "m2")).toBe(false);
    const caido = client(() => Response.json({ detail: "Esa respuesta no existe." }, { status: 404 }));
    await expect(caido.chats.remember("chat_1", "x")).rejects.toThrow("Esa respuesta no existe.");
  });
});

describe("applyChatTurnEvent", () => {
  const message = (id: string, role: "user" | "assistant", content: string) =>
    ({ id, role, content, seq: 0, chat_id: "c", private: false, status: "ok", error: "", created_at: "" }) as const;

  it("arma el turno: el pedido, lo que llega de a poco y la respuesta guardada", () => {
    let view: ChatView = { messages: [], streaming: "" };
    view = applyChatTurnEvent(view, { type: "user", message: message("m1", "user", "hola") });
    view = applyChatTurnEvent(view, { type: "delta", text: "Ho" });
    view = applyChatTurnEvent(view, { type: "delta", text: "la" });
    expect(view.streaming).toBe("Hola");

    view = applyChatTurnEvent(view, { type: "done", message: message("m2", "assistant", "Hola.") });

    expect(view.streaming).toBe("");
    expect(view.messages.map((m) => m.id)).toEqual(["m1", "m2"]);
  });

  it("reintentar deja la charla hasta el pedido: la respuesta vieja se va", () => {
    let view: ChatView = {
      messages: [message("m1", "user", "hola"), message("m2", "assistant", "Hola."), message("m3", "user", "¿y?"), message("m4", "assistant", "Mal")],
      streaming: "",
    };
    view = applyChatTurnEvent(view, { type: "retry", message: message("m3", "user", "¿y?") });
    expect(view.messages.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
    view = applyChatTurnEvent(view, { type: "done", message: message("m5", "assistant", "Bien") });
    expect(view.messages.map((m) => m.id)).toEqual(["m1", "m2", "m3", "m5"]);
  });

  it("una falla también cierra lo que se estaba escribiendo, y nada se repite", () => {
    const failed = { ...message("m2", "assistant", ""), status: "failed" as const, error: "se cayó" };
    let view: ChatView = { messages: [message("m1", "user", "hola")], streaming: "Ho" };
    view = applyChatTurnEvent(view, { type: "user", message: message("m1", "user", "hola") });
    view = applyChatTurnEvent(view, { type: "error", message: failed });

    expect(view.streaming).toBe("");
    expect(view.messages.map((m) => m.id)).toEqual(["m1", "m2"]);
  });
});

describe("chatToOpen", () => {
  const chats = [{ id: "nueva" }, { id: "vieja" }] as ChatSummary[];

  it("vuelve a la que se estaba mirando si sigue existiendo", () => {
    expect(chatToOpen(chats, "vieja")).toBe("vieja");
  });

  it("si se borró o es la primera vez, la que se movió último; sin charlas, ninguna", () => {
    expect(chatToOpen(chats, "borrada")).toBe("nueva");
    expect(chatToOpen(chats, null)).toBe("nueva");
    expect(chatToOpen([], "vieja")).toBeNull();
  });
});

describe("followsBottom", () => {
  it("al fondo sigue; si la persona sube deja de seguir; si el texto crece sin que suba, sigue", () => {
    expect(followsBottom(false, 500, 500, 10)).toBe(true);
    expect(followsBottom(true, 300, 500, 400)).toBe(false);
    expect(followsBottom(true, 500, 480, 400)).toBe(true);
    expect(followsBottom(false, 500, 480, 400)).toBe(false);
  });
});

describe("detener una respuesta", () => {
  it("pide /stop de esa charla y dice si había algo en curso", async () => {
    const fetch = vi.fn(async () => Response.json({ stopping: true }));
    const chats = createChatsClient({ baseUrl: "http://pc:8190", headers: () => ({ Authorization: "Bearer t" }), fetch });

    await expect(chats.stop("chat 1")).resolves.toBe(true);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://pc:8190/v1/chats/chat%201/stop");
    expect(init.method).toBe("POST");
  });

  it("sin nada en curso devuelve false; una falla se avisa", async () => {
    await expect(createChatsClient({ baseUrl: "", fetch: async () => Response.json({ stopping: false }) }).stop("c")).resolves.toBe(false);
    await expect(createChatsClient({ baseUrl: "", fetch: async () => new Response("", { status: 404 }) }).stop("c")).rejects.toThrow();
  });
});
