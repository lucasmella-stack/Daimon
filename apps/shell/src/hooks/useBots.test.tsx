// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

import type { Bot, BotDraft, BotMessage, BotsListing, MailProposal } from "../app/botsApi";
import { approvalSecret } from "../app/approvalSecret";
import { CONEXION_CORTADA, APROBACION_EN_LA_MAQUINA, type ApproveOutcome } from "../app/approvalText";
import { getBackendHost } from "../app/remote";
import { useBots } from "./useBots";

vi.mock("../app/approvalSecret", () => ({ approvalSecret: vi.fn(async () => CLAVE_DE_PRUEBA) }));
vi.mock("../app/remote", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../app/remote")>()),
  getBackendHost: vi.fn(() => ""),
}));

const CLAVE_DE_PRUEBA = "c".repeat(64);

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function bot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: "bot_1",
    name: "Ecobot",
    mission: "Cuidar las plantas.",
    personality: "",
    eye_style: "daimon",
    shell_color: "crema",
    model: "local",
    effort: "",
    daily_wakeups: 48,
    mail_account: "",
    unread: 0,
    tools: [],
    archived: false,
    created_at: "2026-10-12T10:00:00+00:00",
    updated_at: "2026-10-12T10:00:00+00:00",
    last_message: "",
    last_at: "",
    ...overrides,
  };
}

function message(seq: number, role: BotMessage["role"], content: string, over: Partial<BotMessage> = {}): BotMessage {
  return {
    id: `msg_${seq}`,
    seq,
    thread_id: "bot_1",
    role,
    content,
    steps: [],
    status: "ok",
    error: "",
    created_at: "2026-10-12T10:00:00+00:00",
    ...over,
  };
}

const DRAFT: BotDraft = {
  id: "draft_1",
  name: "Inbox Keeper",
  mission: "Revisar el correo.",
  personality: "",
  eye_style: "ada",
  shell_color: "rojo",
  status: "pending",
  bot_id: null,
  created_at: "2026-10-12T10:00:00+00:00",
};

type Scripted = Response & { botEvents?: Array<{ message?: BotMessage }> };

/** Un turno ya guionado. Lleva sus eventos aparte para que el host de mentira los "guarde". */
function sse(...events: object[]): Scripted {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
  const response: Scripted = new Response(body, { headers: { "content-type": "text/event-stream" } });
  response.botEvents = events as Array<{ message?: BotMessage }>;
  return response;
}

/** Un host de mentira: estado en memoria y un turno guionado por pedido. */
class FakeHost {
  listing: BotsListing = { creator: { id: "daimon", last_message: "", last_at: "" }, bots: [bot()], drafts: [] };
  threads = new Map<string, { messages: BotMessage[]; busy: boolean }>([
    ["daimon", { messages: [], busy: false }],
    ["bot_1", { messages: [], busy: false }],
  ]);

  private record(threadId: string, events: Array<{ message?: BotMessage }>, retry: boolean): void {
    const stored = this.threads.get(threadId) ?? { messages: [], busy: false };
    // Sólo el último turno, si falló: es el único que el host reintenta.
    const last = stored.messages.length - 1;
    let messages = stored.messages.map((m, index) =>
      retry && index === last && m.status === "failed" ? { ...m, status: "retried" as const } : m,
    );
    for (const event of events) {
      if (!event.message) continue;
      const incoming = event.message;
      messages = messages.some((m) => m.id === incoming.id) ? messages : [...messages, incoming];
    }
    this.threads.set(threadId, { messages, busy: false });
  }

  /** Fija lo que el host tiene guardado de un hilo. */
  thread(id: string, messages: BotMessage[], busy = false): void {
    this.threads.set(id, { messages, busy });
  }
  turns: Array<Response | (() => Response | Promise<Response>)> = [];
  calls: Array<{ method: string; path: string; body: unknown }> = [];
  down = false;
  /** Sólo falla la relectura de una charla (un corte breve), no la lista. */
  failReads = false;
  /** Lo que tarda en llegar la relectura de una charla, con lo que había al pedirla. */
  readDelay = 0;
  models = {
    local: { ref: "local", model: "qwen", provider: null, variants: [] },
    cloud: [{ ref: "connection:pc_1/deepseek-flash", model: "deepseek-flash", provider: "deepseek", variants: ["low", "high"] }],
    cloud_default: "connection:pc_1/deepseek-flash",
  };
  settings = { model: "local", effort: "" };
  rejectPatch = false;
  /** Las propuestas de correo de cada hilo, como las guarda el host. */
  proposals = new Map<string, MailProposal[]>();
  /** Lo que llega en la cabecera de aprobación de cada pedido: sólo el de aprobar la lleva. */
  approvalHeaders: Array<{ method: string; path: string; approval: string | null }> = [];
  /** Lo que devuelve aprobar: `done` (salió), `failed` (no salió), o un error HTTP. */
  approveOutcome: "done" | "failed" | { status: number; detail: string } = "done";
  /** Un corte de red en el próximo aprobar: `antes` no llegó al host; `despues` salió y la respuesta se perdió. */
  failApprove: "antes" | "despues" | null = null;
  /** Respuestas de lista que se retienen: cada lectura toma la siguiente y espera a que la suelten. */
  holds: Promise<void>[] = [];
  /** La lectura de propuestas falla (un corte), sin tocar lo demás. */
  failProposalReads = false;

  fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = new URL(String(input), "http://host.test").pathname;
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    this.calls.push({ method, path, body });
    const approval = new Headers(init?.headers).get("x-daimon-approval");
    this.approvalHeaders.push({ method, path, approval });
    if (this.down) throw new TypeError("Failed to fetch");

    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
    if (method === "GET" && path === "/v1/bots") return json(this.listing);
    if (method === "GET" && path === "/v1/bots/models") return json(this.models);
    if (path === "/v1/bots/settings") {
      if (method === "PUT") this.settings = body as { model: string; effort: string };
      return json(this.settings);
    }
    const patched = /^\/v1\/bots\/([^/]+)$/.exec(path);
    if (patched && method === "PATCH") {
      const id = patched[1] ?? "";
      if (this.rejectPatch) return json({ detail: "modelo desconocido" }, 422);
      this.listing = {
        ...this.listing,
        bots: this.listing.bots.map((b) => (b.id === id ? { ...b, ...(body as object) } : b)),
      };
      return json(this.listing.bots.find((b) => b.id === id));
    }
    const thread = /^\/v1\/bots\/([^/]+)\/messages$/.exec(path);
    if (thread && method === "GET") {
      if (this.failReads) throw new TypeError("Failed to fetch");
      const found = this.threads.get(thread[1] ?? "");
      if (this.readDelay) await new Promise((resolve) => setTimeout(resolve, this.readDelay));
      return found ? json(found) : json({ detail: "no existe" }, 404);
    }
    const retry = /^\/v1\/bots\/([^/]+)\/retry$/.exec(path);
    if ((thread && method === "POST") || retry) {
      const next = this.turns.shift();
      if (!next) return json({ detail: "sin guion" }, 500);
      const response: Scripted = await (typeof next === "function" ? next() : next);
      // Como el host de verdad: lo que el turno dijo queda guardado en el hilo, y
      // al reintentar, el fallo anterior pasa a `retried`.
      const threadId = (thread ?? retry)?.[1] ?? "";
      if (response.botEvents) this.record(threadId, response.botEvents, Boolean(retry));
      return response;
    }
    const confirm = /^\/v1\/bots\/drafts\/([^/]+)\/confirm$/.exec(path);
    if (confirm) {
      const created = bot({ id: "bot_2", name: "Inbox Keeper", eye_style: "ada", shell_color: "rojo" });
      this.listing = { ...this.listing, bots: [created, ...this.listing.bots], drafts: [] };
      this.thread("bot_2", []);
      return json(created, 201);
    }
    if (/\/drafts\/[^/]+\/discard$/.test(path)) {
      this.listing = { ...this.listing, drafts: [] };
      return json({ ...DRAFT, status: "discarded" });
    }
    if (method === "DELETE") {
      this.listing = { ...this.listing, bots: this.listing.bots.map((b) => ({ ...b, archived: true })) };
      return json(this.listing.bots[0]);
    }
    if (/\/restore$/.test(path)) {
      this.listing = { ...this.listing, bots: this.listing.bots.map((b) => ({ ...b, archived: false })) };
      return json(this.listing.bots[0]);
    }
    const listed = /^\/v1\/bots\/([^/]+)\/proposals$/.exec(path);
    if (listed && method === "GET") {
      if (this.failProposalReads) throw new TypeError("Failed to fetch");
      // La lectura toma lo que había al pedirla: si la respuesta se retiene, llega vieja.
      const snapshot = [...(this.proposals.get(listed[1] ?? "") ?? [])];
      const hold = this.holds.shift();
      if (hold) await hold;
      return json(snapshot);
    }
    const decided = /^\/v1\/bots\/([^/]+)\/proposals\/([^/]+)\/(approve|discard)$/.exec(path);
    if (decided && method === "POST") {
      const [, thread = "", proposalId = "", action = ""] = decided;
      if (action === "approve") {
        if (approval !== CLAVE_DE_PRUEBA) return json({ detail: "Esto sólo se aprueba desde la ventana de Daimon." }, 403);
        if (typeof this.approveOutcome === "object") return json({ detail: this.approveOutcome.detail }, this.approveOutcome.status);
      }
      const corte = action === "approve" ? this.failApprove : null;
      if (corte === "antes") {
        this.failApprove = null;
        throw new TypeError("Failed to fetch");
      }
      const list = this.proposals.get(thread) ?? [];
      const found = list.find((p) => p.id === proposalId);
      if (!found) return json({ detail: "no existe esa propuesta" }, 404);
      const status = action === "discard" ? "discarded" : this.approveOutcome === "failed" ? "failed" : "done";
      const updated = { ...found, status: status as MailProposal["status"] };
      this.proposals.set(thread, list.map((p) => (p.id === proposalId ? updated : p)));
      if (corte === "despues") {
        this.failApprove = null;
        throw new TypeError("Failed to fetch");
      }
      return json(updated);
    }
    return json({ detail: "ruta de prueba desconocida" }, 500);
  });
}

async function mount(host: FakeHost, thread?: string) {
  if (thread) localStorage.setItem("daimon.bots.thread", JSON.stringify(thread));
  vi.stubGlobal("fetch", host.fetch);
  const view = renderHook(() => useBots());
  // La evidencia de que los dos efectos de arranque terminaron: lista y charla cargadas.
  await waitFor(() => {
    expect(view.result.current.available).not.toBeNull();
    expect(view.result.current.loadingMessages).toBe(false);
  });
  return view;
}

describe("useBots: arranque", () => {
  it("carga los bots y abre el hilo del creador", async () => {
    const host = new FakeHost();
    host.listing.bots.push(bot({ id: "bot_9", name: "Viejo", archived: true }));

    const { result } = await mount(host);

    expect(result.current.available).toBe(true);
    expect(result.current.bots.map((b) => b.name)).toEqual(["Ecobot"]);
    expect(result.current.archived.map((b) => b.name)).toEqual(["Viejo"]);
    expect(result.current.activeThread).toBe("daimon");
    expect(result.current.activeBot).toBeNull();
    expect(host.calls.some((call) => call.path === "/v1/bots/daimon/messages")).toBe(true);
  });

  it("vuelve al hilo que estaba abierto", async () => {
    const host = new FakeHost();
    host.thread("bot_1", [message(1, "user", "hola"), message(2, "assistant", "Hola, soy Ecobot.")]);

    const { result } = await mount(host, "bot_1");

    expect(result.current.activeBot?.name).toBe("Ecobot");
    expect(result.current.messages.map((m) => m.content)).toEqual(["hola", "Hola, soy Ecobot."]);
  });

  it("si el hilo guardado ya no existe vuelve al creador", async () => {
    const { result } = await mount(new FakeHost(), "bot_borrado");

    await waitFor(() => expect(result.current.activeThread).toBe("daimon"));
  });

  it("con el host apagado lo dice en vez de quedar cargando", async () => {
    const host = new FakeHost();
    host.down = true;

    const { result } = await mount(host);

    expect(result.current.available).toBe(false);
    expect(result.current.listError).toBeTruthy();
    expect(result.current.bots).toEqual([]);
  });
});

describe("useBots: un turno", () => {
  it("muestra lo que el bot va escribiendo y al final el mensaje guardado", async () => {
    const host = new FakeHost();
    let release: (response: Response) => void = () => undefined;
    host.turns.push(() => new Promise<Response>((resolve) => (release = resolve)));
    const { result } = await mount(host, "bot_1");

    let sending: Promise<unknown> = Promise.resolve();
    act(() => {
      sending = result.current.send("  ¿quién sos?  ");
    });
    await waitFor(() => expect(result.current.busy).toBe(true));

    const user = message(1, "user", "¿quién sos?");
    const reply = message(2, "assistant", "Hola, soy Ecobot.");
    await act(async () => {
      release(
        sse(
          { type: "user", message: user },
          { type: "delta", text: "Hola, " },
          { type: "delta", text: "soy Ecobot." },
          { type: "done", message: reply },
        ),
      );
      await sending;
    });

    expect(result.current.messages).toEqual([user, reply]);
    expect(result.current.streaming).toBe("");
    expect(result.current.busy).toBe(false);
    const sent = host.calls.find((call) => call.method === "POST" && call.path.endsWith("/messages"));
    expect(sent?.body).toEqual({ text: "¿quién sos?" });
  });

  it("la respuesta que llegó con el hilo a la vista queda marcada para escribirse; al cambiar de hilo, no", async () => {
    const host = new FakeHost();
    const reply = message(2, "assistant", "Hola.");
    host.turns.push(sse({ type: "user", message: message(1, "user", "hola") }, { type: "done", message: reply }));
    const { result } = await mount(host, "bot_1");
    expect(result.current.freshReplyId).toBeNull();

    await act(async () => {
      await result.current.send("hola");
    });
    expect(result.current.freshReplyId).toBe(reply.id);

    act(() => result.current.selectThread("daimon"));
    await waitFor(() => expect(result.current.activeThread).toBe("daimon"));
    act(() => result.current.selectThread("bot_1"));
    await waitFor(() => expect(result.current.activeThread).toBe("bot_1"));
    expect(result.current.freshReplyId).toBeNull();
  });

  it("al usar una herramienta descarta el preámbulo y dice cuál usa", async () => {
    const host = new FakeHost();
    host.turns.push(
      sse(
        { type: "user", message: message(1, "user", "ponete rojo") },
        { type: "delta", text: "Voy a cambiarme…" },
        { type: "step", tool: "editar_bot" },
        { type: "bot", bot: bot({ shell_color: "rojo" }) },
        { type: "delta", text: "Listo." },
        { type: "done", message: message(2, "assistant", "Listo.") },
      ),
    );
    const { result } = await mount(host, "bot_1");
    // El host ya devuelve el bot cambiado cuando se relee la lista.
    host.listing = { ...host.listing, bots: [bot({ shell_color: "rojo" })] };

    await act(async () => {
      await result.current.send("ponete rojo");
    });

    // El preámbulo no quedó pegado a la respuesta, y el aspecto nuevo ya se ve.
    expect(result.current.messages.map((m) => m.content)).toEqual(["ponete rojo", "Listo."]);
    expect(result.current.activeBot?.shell_color).toBe("rojo");
    expect(result.current.streaming).toBe("");
    expect(result.current.step).toBeNull();
  });

  it("un texto vacío no manda nada", async () => {
    const host = new FakeHost();
    const { result } = await mount(host, "bot_1");

    await act(async () => {
      await result.current.send("   ");
    });

    expect(host.calls.some((call) => call.method === "POST")).toBe(false);
  });

  it("un turno que falla deja el fallo a la vista y se puede reintentar", async () => {
    const host = new FakeHost();
    const user = message(1, "user", "¿estás?");
    const failed = message(2, "assistant", "", { status: "failed", error: "el proveedor respondió 500" });
    const reply = message(3, "assistant", "Ahora sí.");
    host.turns.push(
      sse({ type: "user", message: user }, { type: "error", message: failed }),
      sse({ type: "user", message: user }, { type: "done", message: reply }),
    );
    const { result } = await mount(host, "bot_1");

    await act(async () => {
      await result.current.send("¿estás?");
    });
    expect(result.current.messages).toEqual([user, failed]);
    expect(result.current.canRetry).toBe(true);

    await act(async () => {
      await result.current.retry();
    });
    expect(result.current.messages).toEqual([user, reply]);
    expect(result.current.canRetry).toBe(false);
    expect(host.calls.some((call) => call.path === "/v1/bots/bot_1/retry")).toBe(true);
  });

  it("si el host rechaza el turno muestra el motivo", async () => {
    const host = new FakeHost();
    host.turns.push(new Response(JSON.stringify({ detail: "este bot todavía está contestando" }), { status: 409 }));
    const { result } = await mount(host, "bot_1");

    await act(async () => {
      await result.current.send("hola");
    });

    expect(result.current.turnError).toBe("este bot todavía está contestando");
    expect(result.current.busy).toBe(false);
  });

  it("un mensaje que quedó sin respuesta se puede reintentar", async () => {
    const host = new FakeHost();
    host.thread("bot_1", [message(1, "user", "¿hay alguien?")]);

    const { result } = await mount(host, "bot_1");

    expect(result.current.canRetry).toBe(true);
  });

  it("no muestra los fallos que ya se reintentaron", async () => {
    const host = new FakeHost();
    host.thread("bot_1", [
      message(1, "user", "¿estás?"),
      message(2, "assistant", "", { status: "retried", error: "boom" }),
      message(3, "assistant", "Ahora sí."),
    ]);

    const { result } = await mount(host, "bot_1");

    expect(result.current.messages.map((m) => m.seq)).toEqual([1, 3]);
    expect(result.current.canRetry).toBe(false);
  });

  it("si el host sigue contestando un turno ajeno, relee hasta que termina", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const host = new FakeHost();
      host.thread("bot_1", [message(1, "user", "desde el teléfono")], true);
      const { result } = await mount(host, "bot_1");
      expect(result.current.busy).toBe(true);
      expect(result.current.canRetry).toBe(false);

      host.thread("bot_1", [message(1, "user", "desde el teléfono"), message(2, "assistant", "Listo.")]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });

      await waitFor(() => expect(result.current.busy).toBe(false));
      expect(result.current.messages.map((m) => m.content)).toEqual(["desde el teléfono", "Listo."]);
    } finally {
      vi.useRealTimers();
    }
  });

  // Cada relectura tardaba más que los 2 s del sondeo y se descartaban todas: el bot quedaba «contestando».
  it("con el host lento, el turno ajeno igual se ve terminar", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const host = new FakeHost();
      host.thread("bot_1", [message(1, "user", "desde el teléfono")], true);
      const { result } = await mount(host, "bot_1");
      expect(result.current.busy).toBe(true);

      host.readDelay = 2500;
      host.thread("bot_1", [message(1, "user", "desde el teléfono"), message(2, "assistant", "Listo.")]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9000);
      });

      expect(result.current.busy).toBe(false);
      expect(result.current.messages.map((m) => m.content)).toEqual(["desde el teléfono", "Listo."]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("useBots: fichas y archivo", () => {
  it("una ficha que llega en el turno queda pendiente, sin bot nuevo", async () => {
    const host = new FakeHost();
    host.turns.push(
      sse(
        { type: "user", message: message(1, "user", "haceme un bot de correo", { thread_id: "daimon" }) },
        { type: "step", tool: "crear_bot" },
        { type: "draft", draft: DRAFT },
        { type: "done", message: message(2, "assistant", "Te preparé la ficha.", { thread_id: "daimon" }) },
      ),
    );
    host.listing = { ...host.listing, drafts: [DRAFT] };
    const { result } = await mount(host);
    // Al montar ya estaba pendiente en el host: la del turno no la duplica.
    expect(result.current.drafts).toEqual([DRAFT]);

    await act(async () => {
      await result.current.send("haceme un bot de correo");
    });

    expect(result.current.drafts).toEqual([DRAFT]);
    expect(result.current.bots.map((b) => b.name)).toEqual(["Ecobot"]);
  });

  it("confirmar una ficha crea el bot y abre su hilo", async () => {
    const host = new FakeHost();
    host.listing = { ...host.listing, drafts: [DRAFT] };
    const { result } = await mount(host);

    await act(async () => {
      await result.current.confirmDraft("draft_1");
    });

    await waitFor(() => expect(result.current.activeThread).toBe("bot_2"));
    expect(result.current.drafts).toEqual([]);
    expect(result.current.bots.map((b) => b.name)).toEqual(["Inbox Keeper", "Ecobot"]);
    expect(result.current.activeBot?.name).toBe("Inbox Keeper");
  });

  it("descartar una ficha la saca de la lista", async () => {
    const host = new FakeHost();
    host.listing = { ...host.listing, drafts: [DRAFT] };
    const { result } = await mount(host);

    await act(async () => {
      await result.current.discardDraft("draft_1");
    });

    expect(result.current.drafts).toEqual([]);
    expect(result.current.bots.map((b) => b.name)).toEqual(["Ecobot"]);
  });

  it("archivar y restaurar mueven el bot de lista", async () => {
    const host = new FakeHost();
    const { result } = await mount(host, "bot_1");

    await act(async () => {
      await result.current.archive("bot_1");
    });
    expect(result.current.bots).toEqual([]);
    expect(result.current.archived.map((b) => b.name)).toEqual(["Ecobot"]);
    expect(result.current.activeBot?.archived).toBe(true);

    await act(async () => {
      await result.current.restore("bot_1");
    });
    expect(result.current.bots.map((b) => b.name)).toEqual(["Ecobot"]);
    expect(result.current.archived).toEqual([]);
  });
});

/** Una respuesta SSE que el test va entregando de a un evento. */
function liveTurn() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) }));
  return {
    response,
    push: (event: object) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)),
    close: () => controller.close(),
  };
}

describe("useBots: varios hilos a la vez", () => {
  it("un mensaje mandado mientras otro bot sigue contestando no se pierde", async () => {
    const host = new FakeHost();
    const slow = liveTurn();
    host.turns.push(
      slow.response,
      sse(
        { type: "user", message: message(5, "user", "hola Daimon", { thread_id: "daimon" }) },
        { type: "done", message: message(6, "assistant", "Hola.", { thread_id: "daimon" }) },
      ),
    );
    const { result } = await mount(host, "bot_1");

    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.send("pregunta larga");
    });
    await waitFor(() => expect(result.current.busy).toBe(true));

    act(() => result.current.selectThread("daimon"));
    await waitFor(() => expect(result.current.loadingMessages).toBe(false));
    expect(result.current.busy).toBe(false);
    await act(async () => {
      await result.current.send("hola Daimon");
    });

    expect(host.calls.filter((call) => call.method === "POST").map((call) => call.path)).toEqual([
      "/v1/bots/bot_1/messages",
      "/v1/bots/daimon/messages",
    ]);
    expect(result.current.messages.map((m) => m.content)).toEqual(["hola Daimon", "Hola."]);

    await act(async () => {
      slow.close();
      await first;
    });
  });

  it("lo escrito mientras contesta queda en fila y sale todo junto cuando termina", async () => {
    const host = new FakeHost();
    const slow = liveTurn();
    host.turns.push(
      slow.response,
      sse(
        { type: "user", message: message(3, "user", "dos\n\ntres") },
        { type: "done", message: message(4, "assistant", "Van las dos.") },
      ),
    );
    const { result } = await mount(host, "bot_1");

    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.send("uno");
    });
    await waitFor(() => expect(result.current.busy).toBe(true));
    act(() => {
      void result.current.send("dos");
      void result.current.send("tres");
    });

    // Mientras contesta, un solo pedido al host y lo demás a la vista, esperando.
    expect(host.calls.filter((call) => call.method === "POST")).toHaveLength(1);
    expect(result.current.queued).toEqual(["dos", "tres"]);

    await act(async () => {
      slow.push({ type: "done", message: message(2, "assistant", "Uno.") });
      slow.close();
      await first;
    });
    await waitFor(() => expect(result.current.queued).toEqual([]));
    await waitFor(() => expect(result.current.messages.map((m) => m.content)).toContain("Van las dos."));
    const posts = host.calls.filter((call) => call.method === "POST");
    expect(posts.map((call) => call.body)).toEqual([{ text: "uno" }, { text: "dos\n\ntres" }]);
  });

  it("la foto viaja con su mensaje", async () => {
    const host = new FakeHost();
    host.turns.push(sse({ type: "done", message: message(2, "assistant", "Un potus.") }));
    const { result } = await mount(host, "bot_1");

    await act(async () => {
      await result.current.send("¿qué planta es?", "data:image/png;base64,AAAA");
    });

    const posts = host.calls.filter((call) => call.method === "POST");
    expect(posts.map((call) => call.body)).toEqual([{ text: "¿qué planta es?", image: "data:image/png;base64,AAAA" }]);
  });

  it("una foto no entra en la fila: con el bot contestando no se manda y se dice", async () => {
    const host = new FakeHost();
    const slow = liveTurn();
    host.turns.push(slow.response);
    const { result } = await mount(host, "bot_1");

    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.send("uno");
    });
    await waitFor(() => expect(result.current.busy).toBe(true));
    let devuelto: string | null = "sin respuesta";
    await act(async () => {
      devuelto = await result.current.send("mirá", "data:image/png;base64,AAAA");
    });

    // La fila junta textos en un mensaje y el host recibe una foto por turno: se perdería.
    expect(devuelto).toBeNull();
    expect(result.current.queued).toEqual([]);
    expect(result.current.turnError).toContain("para mandar la foto");
    expect(host.calls.filter((call) => call.method === "POST")).toHaveLength(1);

    await act(async () => {
      slow.push({ type: "done", message: message(2, "assistant", "Uno.") });
      slow.close();
      await first;
    });
  });

  it("lo mandado en fila devuelve la respuesta del turno en que sale, una sola vez", async () => {
    const host = new FakeHost();
    const slow = liveTurn();
    host.turns.push(
      slow.response,
      sse(
        { type: "user", message: message(3, "user", "dos\n\ntres") },
        { type: "done", message: message(4, "assistant", "Van las dos.") },
      ),
    );
    const { result } = await mount(host, "bot_1");

    let first: Promise<unknown> = Promise.resolve();
    let second: Promise<string | null> = Promise.resolve("");
    let third: Promise<string | null> = Promise.resolve("");
    act(() => {
      first = result.current.send("uno");
    });
    await waitFor(() => expect(result.current.busy).toBe(true));
    act(() => {
      second = result.current.send("dos");
      third = result.current.send("tres");
    });
    await act(async () => {
      slow.push({ type: "done", message: message(2, "assistant", "Uno.") });
      slow.close();
      await first;
    });

    // La voz dice lo que devuelve cada envío: la respuesta va al último, para no decirla dos veces.
    await expect(third).resolves.toBe("Van las dos.");
    await expect(second).resolves.toBeNull();
  });

  it("con el bot ocupado por el teléfono, lo escrito espera a que termine ese turno", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const host = new FakeHost();
      host.thread("bot_1", [message(1, "user", "desde el teléfono")], true);
      host.turns.push(
        sse(
          { type: "user", message: message(3, "user", "y otra cosa") },
          { type: "done", message: message(4, "assistant", "Hecho.") },
        ),
      );
      const { result } = await mount(host, "bot_1");
      expect(result.current.busy).toBe(true);

      act(() => {
        void result.current.send("y otra cosa");
      });
      expect(result.current.queued).toEqual(["y otra cosa"]);
      expect(host.calls.filter((call) => call.method === "POST")).toHaveLength(0);

      host.thread("bot_1", [message(1, "user", "desde el teléfono"), message(2, "assistant", "Listo.")]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });
      await waitFor(() => expect(host.calls.filter((call) => call.method === "POST")).toHaveLength(1));
      expect(result.current.queued).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("un mensaje en fila se puede quitar antes de que salga", async () => {
    const host = new FakeHost();
    const slow = liveTurn();
    host.turns.push(
      slow.response,
      sse(
        { type: "user", message: message(3, "user", "tres") },
        { type: "done", message: message(4, "assistant", "Tres.") },
      ),
    );
    const { result } = await mount(host, "bot_1");

    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.send("uno");
    });
    await waitFor(() => expect(result.current.busy).toBe(true));
    let queuedSend: Promise<string | null> = Promise.resolve("x");
    act(() => {
      queuedSend = result.current.send("dos");
      void result.current.send("tres");
    });
    act(() => result.current.unqueue(0));
    expect(result.current.queued).toEqual(["tres"]);
    // Quien esperaba ese envío no queda colgado, y no tiene respuesta que decir.
    await expect(queuedSend).resolves.toBeNull();

    await act(async () => {
      slow.close();
      await first;
    });
    await waitFor(() => expect(result.current.queued).toEqual([]));
    await waitFor(() => expect(result.current.busy).toBe(false));
    const posts = host.calls.filter((call) => call.method === "POST");
    expect(posts.map((call) => call.body)).toEqual([{ text: "uno" }, { text: "tres" }]);
  });

  it("si el host rechaza lo que estaba en fila, vuelve a la fila y sale cuando el bot se libera", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const host = new FakeHost();
      const slow = liveTurn();
      host.turns.push(
        slow.response,
        // Mientras tanto el teléfono le habló: el host dice que sigue ocupado.
        () => {
          host.thread("bot_1", [message(9, "user", "desde el teléfono")], true);
          return new Response(JSON.stringify({ detail: "este bot todavía está contestando" }), { status: 409 });
        },
        sse(
          { type: "user", message: message(11, "user", "dos") },
          { type: "done", message: message(12, "assistant", "Dos.") },
        ),
      );
      const { result } = await mount(host, "bot_1");

      let first: Promise<unknown> = Promise.resolve();
      let queuedSend: Promise<string | null> = Promise.resolve(null);
      act(() => {
        first = result.current.send("uno");
      });
      await waitFor(() => expect(result.current.busy).toBe(true));
      act(() => {
        queuedSend = result.current.send("dos");
      });
      await act(async () => {
        slow.close();
        await first;
      });

      // El rechazo no lo pierde: queda a la vista, esperando.
      await waitFor(() => expect(host.calls.filter((call) => call.method === "POST")).toHaveLength(2));
      await waitFor(() => expect(result.current.queued).toEqual(["dos"]));

      host.thread("bot_1", [message(9, "user", "desde el teléfono"), message(10, "assistant", "Listo.")]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });
      await waitFor(() => expect(result.current.queued).toEqual([]));
      await expect(queuedSend).resolves.toBe("Dos.");
      const posts = host.calls.filter((call) => call.method === "POST");
      expect(posts.map((call) => call.body)).toEqual([{ text: "uno" }, { text: "dos" }, { text: "dos" }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("un rechazo en un hilo que no se está mirando no se reintenta sin parar", async () => {
    const host = new FakeHost();
    const slow = liveTurn();
    const busy = () => new Response(JSON.stringify({ detail: "este bot todavía está contestando" }), { status: 409 });
    host.turns.push(slow.response, busy, busy, busy);
    const { result } = await mount(host, "bot_1");

    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.send("uno");
    });
    await waitFor(() => expect(result.current.busy).toBe(true));
    act(() => {
      void result.current.send("dos");
    });
    act(() => result.current.selectThread("daimon"));
    await act(async () => {
      slow.close();
      await first;
    });

    await waitFor(() => expect(host.calls.filter((call) => call.method === "POST")).toHaveLength(2));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 200)));
    // Espera un rato en vez de insistir en el acto.
    expect(host.calls.filter((call) => call.method === "POST")).toHaveLength(2);
  });

  it("un rechazo se vuelve a probar solo al rato, aunque el hilo no esté a la vista", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const host = new FakeHost();
      const slow = liveTurn();
      host.turns.push(
        slow.response,
        () => new Response(JSON.stringify({ detail: "este bot todavía está contestando" }), { status: 409 }),
        sse(
          { type: "user", message: message(5, "user", "dos") },
          { type: "done", message: message(6, "assistant", "Dos.") },
        ),
      );
      const { result } = await mount(host, "bot_1");

      let first: Promise<unknown> = Promise.resolve();
      let queuedSend: Promise<string | null> = Promise.resolve(null);
      act(() => {
        first = result.current.send("uno");
      });
      await waitFor(() => expect(result.current.busy).toBe(true));
      act(() => {
        queuedSend = result.current.send("dos");
      });
      act(() => result.current.selectThread("daimon"));
      await act(async () => {
        slow.close();
        await first;
      });
      await waitFor(() => expect(host.calls.filter((call) => call.method === "POST")).toHaveLength(2));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5100);
      });
      // Quien esperaba ese envío (la voz) no queda colgado para siempre.
      await expect(queuedSend).resolves.toBe("Dos.");
      expect(host.calls.filter((call) => call.method === "POST")).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lo nuevo no se adelanta a lo que quedó en fila tras un corte", async () => {
    const host = new FakeHost();
    const slow = liveTurn();
    host.turns.push(slow.response, () => {
      host.failReads = true;
      throw new TypeError("Failed to fetch");
    });
    const { result } = await mount(host, "bot_1");

    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.send("uno");
    });
    await waitFor(() => expect(result.current.busy).toBe(true));
    act(() => {
      void result.current.send("dos");
    });
    await act(async () => {
      slow.close();
      await first;
    });
    await waitFor(() => expect(host.calls.filter((call) => call.method === "POST")).toHaveLength(2));
    await waitFor(() => expect(result.current.queued).toEqual(["dos"]));
    expect(result.current.busy).toBe(false);

    // Escribir de nuevo reintenta la fila, y lo nuevo sale detrás de lo que esperaba.
    host.failReads = false;
    act(() => {
      void result.current.send("tres");
    });
    await waitFor(() => expect(host.calls.filter((call) => call.method === "POST")).toHaveLength(3));
    expect(host.calls.filter((call) => call.method === "POST")[2]?.body).toEqual({ text: "dos\n\ntres" });
  });

  it("send devuelve lo que el bot contestó (lo usa la voz)", async () => {
    const host = new FakeHost();
    host.turns.push(
      sse(
        { type: "user", message: message(1, "user", "hola") },
        { type: "done", message: message(2, "assistant", "Hola, soy Ecobot.") },
      ),
    );
    const { result } = await mount(host, "bot_1");

    let reply: string | null = "";
    await act(async () => {
      reply = await result.current.send("hola");
    });
    expect(reply).toBe("Hola, soy Ecobot.");
  });

  it("al volver a un hilo que sigue contestando no muestra un texto empezado por la mitad", async () => {
    const host = new FakeHost();
    const slow = liveTurn();
    host.turns.push(slow.response);
    const user = message(1, "user", "contame");
    const reply = message(2, "assistant", "Hola, soy Ecobot.");
    const { result } = await mount(host, "bot_1");

    let sending: Promise<unknown> = Promise.resolve();
    act(() => {
      sending = result.current.send("contame");
    });
    await waitFor(() => expect(result.current.busy).toBe(true));
    await act(async () => {
      slow.push({ type: "user", message: user });
      slow.push({ type: "delta", text: "Hola, " });
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.streaming).toBe("Hola, "));

    // Se va a otro hilo y vuelve: el host ya tiene guardada la pregunta.
    host.thread("bot_1", [user]);
    act(() => result.current.selectThread("daimon"));
    await waitFor(() => expect(result.current.loadingMessages).toBe(false));
    act(() => result.current.selectThread("bot_1"));
    await waitFor(() => expect(result.current.messages).toEqual([user]));
    expect(result.current.busy).toBe(true);

    await act(async () => {
      slow.push({ type: "delta", text: "soy Ecobot." });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    // "soy Ecobot." solo sería una respuesta sin principio.
    expect(result.current.streaming).toBe("");

    host.thread("bot_1", [user, reply]);
    await act(async () => {
      slow.push({ type: "done", message: reply });
      slow.close();
      await sending;
    });
    await waitFor(() => expect(result.current.messages).toEqual([user, reply]));
    expect(result.current.busy).toBe(false);
  });
});

describe("useBots: cuando el host falla a mitad", () => {
  it("un corte al releer la charla no saca a la persona del bot ni le borra lo que veía", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const host = new FakeHost();
      host.thread("bot_1", [message(1, "user", "desde el teléfono")], true);
      const { result } = await mount(host, "bot_1");
      expect(result.current.messages.map((m) => m.content)).toEqual(["desde el teléfono"]);

      host.failReads = true;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });

      expect(result.current.activeThread).toBe("bot_1");
      expect(result.current.messages.map((m) => m.content)).toEqual(["desde el teléfono"]);
      expect(JSON.parse(localStorage.getItem("daimon.bots.thread") ?? "null")).toBe("bot_1");

      // Vuelve la red: el sondeo sigue y trae la respuesta.
      host.failReads = false;
      host.thread("bot_1", [message(1, "user", "desde el teléfono"), message(2, "assistant", "Listo.")]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });
      await waitFor(() => expect(result.current.messages.map((m) => m.content)).toEqual(["desde el teléfono", "Listo."]));
    } finally {
      vi.useRealTimers();
    }
  });

  it("si la transmisión se corta, relee la charla y encuentra la respuesta que el host sí guardó", async () => {
    const host = new FakeHost();
    const user = message(1, "user", "contame");
    const reply = message(2, "assistant", "Terminé igual.");
    host.turns.push(() => {
      // El host recibe el turno y lo termina; a la pantalla se le corta la conexión.
      host.thread("bot_1", [user, reply]);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "user", message: user })}\n\n`));
          controller.error(new TypeError("network error"));
        },
      });
      return new Response(body);
    });
    const { result } = await mount(host, "bot_1");

    await act(async () => {
      await result.current.send("contame");
    });

    await waitFor(() => expect(result.current.messages).toEqual([user, reply]));
    expect(result.current.canRetry).toBe(false);
  });

  it("si el host rechaza porque el bot ya está contestando, espera esa respuesta en vez de ofrecer otro envío", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const host = new FakeHost();
      const { result } = await mount(host, "bot_1");
      // Mientras tanto, el teléfono mandó un mensaje a este bot.
      host.thread("bot_1", [message(1, "user", "desde el teléfono")], true);
      host.turns.push(new Response(JSON.stringify({ detail: "este bot todavía está contestando" }), { status: 409 }));

      await act(async () => {
        await result.current.send("hola");
      });
      await waitFor(() => expect(result.current.busy).toBe(true));
      expect(result.current.messages.map((m) => m.content)).toEqual(["desde el teléfono"]);

      host.thread("bot_1", [message(1, "user", "desde el teléfono"), message(2, "assistant", "Listo.")]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });
      await waitFor(() => expect(result.current.busy).toBe(false));
    } finally {
      vi.useRealTimers();
    }
  });

  it("reintentar quita de la vista sólo el fallo que se reintenta", async () => {
    const host = new FakeHost();
    const u1 = message(1, "user", "uno");
    const f1 = message(2, "assistant", "", { status: "failed", error: "boom 1" });
    const u2 = message(3, "user", "dos");
    const f2 = message(4, "assistant", "", { status: "failed", error: "boom 2" });
    const a2 = message(5, "assistant", "ahora sí");
    host.thread("bot_1", [u1, f1, u2, f2]);
    host.turns.push(() => {
      host.thread("bot_1", [u1, f1, u2, { ...f2, status: "retried" }, a2]);
      return sse({ type: "user", message: u2 }, { type: "done", message: a2 });
    });
    const { result } = await mount(host, "bot_1");

    await act(async () => {
      await result.current.retry();
    });

    await waitFor(() => expect(result.current.messages.map((m) => m.seq)).toEqual([1, 2, 3, 5]));
  });

  it("un corte al refrescar la lista no apaga los bots que ya se estaban viendo", async () => {
    const host = new FakeHost();
    const { result } = await mount(host, "bot_1");
    expect(result.current.bots.map((b) => b.name)).toEqual(["Ecobot"]);

    host.down = true;
    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.available).toBe(true);
    expect(result.current.bots.map((b) => b.name)).toEqual(["Ecobot"]);
    expect(result.current.listError).toBeTruthy();
  });

  it("una carga lenta de la charla no pisa el mensaje que se mandó mientras tanto", async () => {
    const host = new FakeHost();
    const { result } = await mount(host);
    let releaseRead: (response: Response) => void = () => undefined;
    const realFetch = host.fetch.getMockImplementation()!;
    let slowUsed = false;
    host.fetch.mockImplementation(async (input, init) => {
      const path = new URL(String(input), "http://host.test").pathname;
      if (path === "/v1/bots/bot_1/messages" && (init?.method ?? "GET") === "GET" && !slowUsed) {
        slowUsed = true;
        return new Promise<Response>((resolve) => (releaseRead = resolve));
      }
      return realFetch(input, init);
    });
    const user = message(1, "user", "hola");
    const reply = message(2, "assistant", "Hola, soy Ecobot.");
    host.turns.push(() => {
      host.thread("bot_1", [user, reply]);
      return sse({ type: "user", message: user }, { type: "done", message: reply });
    });

    act(() => result.current.selectThread("bot_1"));
    await waitFor(() => expect(slowUsed).toBe(true));
    await act(async () => {
      await result.current.send("hola");
    });
    // Recién ahora llega la carga vieja, de cuando la charla estaba vacía.
    await act(async () => {
      releaseRead(new Response(JSON.stringify({ messages: [], busy: false })));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(result.current.messages).toEqual([user, reply]);
  });

  it("ni aunque la carga lenta llegue a mitad del turno, con el bot todavía contestando", async () => {
    const host = new FakeHost();
    const { result } = await mount(host);
    let releaseRead: (response: Response) => void = () => undefined;
    const realFetch = host.fetch.getMockImplementation()!;
    let slowUsed = false;
    host.fetch.mockImplementation(async (input, init) => {
      const path = new URL(String(input), "http://host.test").pathname;
      if (path === "/v1/bots/bot_1/messages" && (init?.method ?? "GET") === "GET" && !slowUsed) {
        slowUsed = true;
        return new Promise<Response>((resolve) => (releaseRead = resolve));
      }
      return realFetch(input, init);
    });
    const user = message(1, "user", "hola");
    const reply = message(2, "assistant", "Hola, soy Ecobot.");
    let turn: ReadableStreamDefaultController<Uint8Array> | null = null;
    const emit = (event: unknown) => turn?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
    host.turns.push(() => new Response(new ReadableStream<Uint8Array>({ start: (controller) => void (turn = controller) })));

    act(() => result.current.selectThread("bot_1"));
    await waitFor(() => expect(slowUsed).toBe(true));
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = result.current.send("hola");
    });
    await waitFor(() => expect(turn).not.toBeNull());
    emit({ type: "user", message: user });
    await waitFor(() => expect(result.current.messages).toEqual([user]));
    await act(async () => {
      releaseRead(new Response(JSON.stringify({ messages: [], busy: false })));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(result.current.messages).toEqual([user]);

    host.thread("bot_1", [user, reply]);
    emit({ type: "done", message: reply });
    turn!.close();
    await act(async () => {
      await sent;
    });
    await waitFor(() => expect(result.current.messages).toEqual([user, reply]));
  });
});

describe("useBots: modelo de cada bot y ajuste general (escritorio)", () => {
  it("dos cambios seguidos y la respuesta del primero llega después", async () => {
    const host = new FakeHost();
    vi.stubGlobal("fetch", host.fetch);
    const { result } = renderHook(() => useBots());
    await waitFor(() => expect(result.current.settings?.model).toBe("local"));
    let first = (_: Response) => {};
    host.fetch.mockImplementationOnce(() => new Promise<Response>((resolve) => (first = resolve)));
    act(() => void result.current.setSettings({ model: "cloud", effort: "" }));
    await act(async () => result.current.setSettings({ model: "cloud", effort: "low" }));
    await act(async () => first(new Response(JSON.stringify({ model: "cloud", effort: "" }))));
    expect(result.current.settings).toEqual({ model: "cloud", effort: "low" });
  });

  it("lo mismo en un bot: la respuesta vieja no pisa lo último que se eligió", async () => {
    const host = new FakeHost();
    vi.stubGlobal("fetch", host.fetch);
    const { result } = renderHook(() => useBots());
    await waitFor(() => expect(result.current.bots).toHaveLength(1));
    let first = (_: Response) => {};
    host.fetch.mockImplementationOnce(() => new Promise<Response>((resolve) => (first = resolve)));
    const viejo = { ...host.listing.bots[0]!, effort: "low" };
    act(() => void result.current.updateBot("bot_1", { effort: "low" }));
    await act(async () => void (await result.current.updateBot("bot_1", { effort: "high" })));
    await act(async () => first(new Response(JSON.stringify(viejo))));
    expect(result.current.bots[0]!.effort).toBe("high");
  });

  it("cambiar el modelo de un bot es optimista y se queda con lo del host", async () => {
    const host = new FakeHost();
    vi.stubGlobal("fetch", host.fetch);
    const { result } = renderHook(() => useBots());
    await waitFor(() => expect(result.current.bots).toHaveLength(1));
    await waitFor(() => expect(result.current.catalog).not.toBeNull());

    let problem: string | null = "sin correr";
    await act(async () => {
      problem = await result.current.updateBot("bot_1", { model: "connection:pc_1/deepseek-flash", effort: "high" });
    });

    expect(problem).toBeNull();
    expect(result.current.bots[0]?.model).toBe("connection:pc_1/deepseek-flash");
    expect(host.calls.find((c) => c.method === "PATCH")?.body).toEqual({ model: "connection:pc_1/deepseek-flash", effort: "high" });
  });

  it("si el host no quiere, vuelve a lo de antes y dice por qué", async () => {
    const host = new FakeHost();
    host.rejectPatch = true;
    vi.stubGlobal("fetch", host.fetch);
    const { result } = renderHook(() => useBots());
    await waitFor(() => expect(result.current.bots).toHaveLength(1));
    const before = result.current.bots[0]?.model;

    let problem: string | null = null;
    await act(async () => {
      problem = await result.current.updateBot("bot_1", { model: "connection:pc_9/otro" });
    });

    expect(problem).toBe("modelo desconocido");
    expect(result.current.bots[0]?.model).toBe(before);
  });

  it("el ajuste general (Mr. Bot Boss) se lee y se guarda con modelo y esfuerzo", async () => {
    const host = new FakeHost();
    vi.stubGlobal("fetch", host.fetch);
    const { result } = renderHook(() => useBots());
    await waitFor(() => expect(result.current.settings).toEqual({ model: "local", effort: "" }));

    await act(async () => {
      await result.current.setSettings({ model: "connection:pc_1/deepseek-flash", effort: "low" });
    });

    expect(result.current.settings).toEqual({ model: "connection:pc_1/deepseek-flash", effort: "low" });
    expect(host.calls.find((c) => c.method === "PUT")?.body).toEqual({ model: "connection:pc_1/deepseek-flash", effort: "low" });
  });

  it("si cambió en Cerebro o al conectar una nube, releerlo lo trae; una lectura vieja no pisa lo recién elegido", async () => {
    const host = new FakeHost();
    vi.stubGlobal("fetch", host.fetch);
    const { result } = renderHook(() => useBots());
    await waitFor(() => expect(result.current.settings?.model).toBe("local"));

    host.settings = { model: "cloud", effort: "" };
    act(() => result.current.refreshModels());
    await waitFor(() => expect(result.current.settings?.model).toBe("cloud"));

    // La lectura sale, la persona elige otro, y recién entonces llega lo de antes.
    let release = (_: Response) => {};
    host.fetch.mockImplementationOnce(host.fetch.getMockImplementation()!); // el catálogo
    host.fetch.mockImplementationOnce(() => new Promise<Response>((resolve) => (release = resolve)));
    act(() => result.current.refreshModels());
    await act(async () => result.current.setSettings({ model: "local", effort: "" }));
    await act(async () => release(new Response(JSON.stringify({ model: "cloud", effort: "" }))));
    expect(result.current.settings?.model).toBe("local");
  });
});

describe("useBots: correo propuesto", () => {
  const CUERPO = "Hola Marta, te mando la factura.";
  function propuesta(over: Partial<MailProposal> = {}): MailProposal {
    return {
      id: "prop_1",
      thread_id: "bot_1",
      kind: "new",
      account: "lucas@example.com",
      to: "marta@example.com",
      cc: [],
      subject: "Factura",
      body: CUERPO,
      responder_a: null,
      reply_subject: null,
      status: "pending",
      detail: "",
      expires_at: "2099-01-01T00:00:00+00:00",
      payload_hash: "d".repeat(64),
      created_at: "2026-11-01T10:00:00+00:00",
      ...over,
    };
  }

  afterEach(() => {
    vi.mocked(getBackendHost).mockReturnValue("");
  });

  it("al abrir un hilo trae sus propuestas", async () => {
    const host = new FakeHost();
    host.proposals.set("bot_1", [propuesta()]);
    const view = await mount(host, "bot_1");
    await waitFor(() => expect(view.result.current.proposals.map((p) => p.id)).toEqual(["prop_1"]));
  });

  it("aprobar manda la huella con la clave en la cabecera, y guarda lo que devuelve el host", async () => {
    const host = new FakeHost();
    host.proposals.set("bot_1", [propuesta()]);
    const view = await mount(host, "bot_1");
    await waitFor(() => expect(view.result.current.proposals).toHaveLength(1));

    let resultado: ApproveOutcome | null = null;
    await act(async () => {
      resultado = await view.result.current.approveProposal(view.result.current.proposals[0]!);
    });

    expect((resultado as ApproveOutcome | null)?.error).toBeNull();
    expect(view.result.current.proposals[0]?.status).toBe("done");
    // La clave sólo viaja en el pedido de aprobar; ningún otro pedido la lleva.
    const conClave = host.approvalHeaders.filter((call) => call.approval !== null);
    expect(conClave).toEqual([{ method: "POST", path: "/v1/bots/bot_1/proposals/prop_1/approve", approval: CLAVE_DE_PRUEBA }]);
    const pedido = host.calls.find((call) => call.path.endsWith("/approve"));
    expect(pedido?.body).toEqual({ payload_hash: "d".repeat(64) });
  });

  it("fuera de la app no pide nada al host y dice por qué", async () => {
    vi.mocked(approvalSecret).mockResolvedValueOnce(null);
    const host = new FakeHost();
    host.proposals.set("bot_1", [propuesta()]);
    const view = await mount(host, "bot_1");
    await waitFor(() => expect(view.result.current.proposals).toHaveLength(1));
    const antes = host.calls.length;

    let resultado: ApproveOutcome | null = null;
    await act(async () => {
      resultado = await view.result.current.approveProposal(view.result.current.proposals[0]!);
    });

    expect((resultado as ApproveOutcome | null)?.error).toBe("Esto se aprueba desde la app de escritorio.");
    expect(host.calls.length).toBe(antes);
  });

  it("con la charla de otra máquina no lee la clave ni pega al host", async () => {
    vi.mocked(getBackendHost).mockReturnValue("http://otra-pc:8180");
    vi.mocked(approvalSecret).mockClear();
    const host = new FakeHost();
    host.proposals.set("bot_1", [propuesta()]);
    const view = await mount(host, "bot_1");
    await waitFor(() => expect(view.result.current.proposals).toHaveLength(1));
    const antes = host.calls.length;

    let resultado: ApproveOutcome | null = null;
    await act(async () => {
      resultado = await view.result.current.approveProposal(view.result.current.proposals[0]!);
    });

    expect((resultado as ApproveOutcome | null)?.error).toBe(APROBACION_EN_LA_MAQUINA);
    expect(approvalSecret).not.toHaveBeenCalled();
    expect(host.calls.length).toBe(antes);
  });

  it("un 409 del host llega como su motivo, y la propuesta queda como estaba", async () => {
    const host = new FakeHost();
    host.proposals.set("bot_1", [propuesta()]);
    host.approveOutcome = { status: 409, detail: "la huella no coincide: el correo cambió" };
    const view = await mount(host, "bot_1");
    await waitFor(() => expect(view.result.current.proposals).toHaveLength(1));

    let resultado: ApproveOutcome | null = null;
    await act(async () => {
      resultado = await view.result.current.approveProposal(view.result.current.proposals[0]!);
    });

    expect((resultado as ApproveOutcome | null)?.error).toBe("la huella no coincide: el correo cambió");
    expect(view.result.current.proposals[0]?.status).toBe("pending");
  });

  it("si se corta la conexión antes de llegar, la relectura la muestra pendiente y se puede reintentar", async () => {
    const host = new FakeHost();
    host.proposals.set("bot_1", [propuesta()]);
    host.failApprove = "antes";
    const view = await mount(host, "bot_1");
    await waitFor(() => expect(view.result.current.proposals).toHaveLength(1));

    let resultado: ApproveOutcome | null = null;
    await act(async () => {
      resultado = await view.result.current.approveProposal(view.result.current.proposals[0]!);
    });

    expect(resultado).toEqual({ error: CONEXION_CORTADA, reintentable: true });
    expect(view.result.current.proposals[0]?.status).toBe("pending");
  });

  it("si se corta la conexión después de salir, la relectura lo muestra enviado y no se reintenta", async () => {
    const host = new FakeHost();
    host.proposals.set("bot_1", [propuesta()]);
    host.failApprove = "despues";
    const view = await mount(host, "bot_1");
    await waitFor(() => expect(view.result.current.proposals).toHaveLength(1));

    let resultado: ApproveOutcome | null = null;
    await act(async () => {
      resultado = await view.result.current.approveProposal(view.result.current.proposals[0]!);
    });

    expect(resultado).toEqual({ error: CONEXION_CORTADA, reintentable: false });
    expect(view.result.current.proposals[0]?.status).toBe("done");
  });

  it("descartar pasa por el host y la tarjeta toma el estado que vuelve", async () => {
    const host = new FakeHost();
    host.proposals.set("bot_1", [propuesta()]);
    const view = await mount(host, "bot_1");
    await waitFor(() => expect(view.result.current.proposals).toHaveLength(1));

    await act(async () => {
      await view.result.current.discardProposal(view.result.current.proposals[0]!);
    });
    expect(view.result.current.proposals[0]?.status).toBe("discarded");
  });

  it("aprobar usa el hilo de la propuesta, no el que se está mirando", async () => {
    const host = new FakeHost();
    host.proposals.set("bot_1", [propuesta()]);
    const view = await mount(host, "bot_1");
    await waitFor(() => expect(view.result.current.proposals).toHaveLength(1));
    act(() => view.result.current.selectThread("daimon"));
    await waitFor(() => expect(view.result.current.loadingMessages).toBe(false));

    await act(async () => {
      await view.result.current.approveProposal(propuesta());
    });

    expect(host.approvalHeaders.some((call) => call.path === "/v1/bots/bot_1/proposals/prop_1/approve")).toBe(true);
  });

  it("una propuesta que llega en el turno aparece, aunque el hilo se relea", async () => {
    const host = new FakeHost();
    const enviada = propuesta();
    host.turns.push(() => {
      host.proposals.set("bot_1", [enviada]);
      return sse(
        { type: "user", message: message(1, "user", "mandale la factura a Marta") },
        { type: "proposal", proposal: enviada },
        { type: "done", message: message(2, "assistant", "Lista para que la revises.") },
      );
    });
    const view = await mount(host, "bot_1");

    await act(async () => {
      await view.result.current.send("mandale la factura a Marta");
    });
    await waitFor(() => expect(view.result.current.proposals.map((p) => p.id)).toEqual(["prop_1"]));

    await act(async () => {
      await view.result.current.reloadThread();
    });
    expect(view.result.current.proposals.map((p) => p.id)).toEqual(["prop_1"]);
  });

  it("un corte al releer la charla no borra las propuestas que se estaban viendo", async () => {
    const host = new FakeHost();
    host.proposals.set("bot_1", [propuesta()]);
    const view = await mount(host, "bot_1");
    await waitFor(() => expect(view.result.current.proposals).toHaveLength(1));

    host.failReads = true;
    await act(async () => {
      await view.result.current.reloadThread();
    });
    expect(view.result.current.proposals).toHaveLength(1);
  });

  it("una relectura vieja que llega tarde no pisa la lista nueva", async () => {
    const host = new FakeHost();
    host.proposals.set("bot_1", [propuesta()]);
    const view = await mount(host, "bot_1");
    await waitFor(() => expect(view.result.current.proposals[0]?.status).toBe("pending"));

    let soltar!: () => void;
    host.holds.push(new Promise<void>((resolve) => (soltar = resolve)));
    // La relectura vieja: su respuesta queda retenida y lleva la lista de antes.
    const vieja = view.result.current.reloadThread();
    host.proposals.set("bot_1", [propuesta({ status: "done" })]);
    await act(async () => {
      await view.result.current.reloadThread();
    });
    expect(view.result.current.proposals[0]?.status).toBe("done");

    soltar();
    await act(async () => {
      await vieja;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.result.current.proposals[0]?.status).toBe("done");
  });

  it("las propuestas de un hilo no se ven en otro", async () => {
    const host = new FakeHost();
    host.proposals.set("bot_1", [propuesta()]);
    const view = await mount(host, "bot_1");
    await waitFor(() => expect(view.result.current.proposals).toHaveLength(1));

    act(() => view.result.current.selectThread("daimon"));
    await waitFor(() => expect(view.result.current.loadingMessages).toBe(false));
    expect(view.result.current.proposals).toEqual([]);
  });

  it("volver a leer trae la lista y dice si la lectura salió", async () => {
    const host = new FakeHost();
    host.proposals.set("bot_1", [propuesta()]);
    const view = await mount(host, "bot_1");
    await waitFor(() => expect(view.result.current.proposals).toHaveLength(1));

    host.failProposalReads = true;
    let caida: boolean | null = null;
    await act(async () => {
      caida = await view.result.current.refreshProposals(propuesta());
    });
    expect(caida).toBe(false);

    host.failProposalReads = false;
    host.proposals.set("bot_1", [propuesta({ status: "done" })]);
    let ok: boolean | null = null;
    await act(async () => {
      ok = await view.result.current.refreshProposals(propuesta());
    });
    expect(ok).toBe(true);
    expect(view.result.current.proposals[0]?.status).toBe("done");
  });

  it("una lectura que empezó antes de aprobar no devuelve el correo a pendiente", async () => {
    const host = new FakeHost();
    host.proposals.set("bot_1", [propuesta()]);
    const view = await mount(host, "bot_1");
    await waitFor(() => expect(view.result.current.proposals[0]?.status).toBe("pending"));

    let soltar!: () => void;
    host.holds.push(new Promise<void>((resolve) => (soltar = resolve)));
    // La lectura empieza antes de aprobar y su respuesta llega con el correo todavía pendiente.
    const vieja = view.result.current.reloadThread();
    await act(async () => {
      await view.result.current.approveProposal(propuesta());
    });
    expect(view.result.current.proposals[0]?.status).toBe("done");

    soltar();
    await act(async () => {
      await vieja;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.result.current.proposals[0]?.status).toBe("done");
  });

  it("una lectura que empezó antes de descartar no devuelve el correo a pendiente", async () => {
    const host = new FakeHost();
    host.proposals.set("bot_1", [propuesta()]);
    const view = await mount(host, "bot_1");
    await waitFor(() => expect(view.result.current.proposals[0]?.status).toBe("pending"));

    let soltar!: () => void;
    host.holds.push(new Promise<void>((resolve) => (soltar = resolve)));
    const vieja = view.result.current.reloadThread();
    await act(async () => {
      await view.result.current.discardProposal(propuesta());
    });
    expect(view.result.current.proposals[0]?.status).toBe("discarded");

    soltar();
    await act(async () => {
      await vieja;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.result.current.proposals[0]?.status).toBe("discarded");
  });
});
