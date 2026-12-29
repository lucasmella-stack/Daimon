// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import type { Bot, BotDraft, BotMessage } from "../../app/botsApi";
import type { BotsApi } from "../../hooks/useBots";
import { fetchMailStatus } from "../../app/mailApi";
import { ARMADO_MS } from "../composer/VoiceEyesButton";
import { BotChatView, type BotChatVoice } from "./BotChatView";

// La burbuja real arrastra el render de markdown y los artefactos: acá importa
// qué mensajes se dibujan y en qué orden, no cómo se pinta cada uno.
vi.mock("../chat/MessageBubble", () => ({
  MessageBubble: ({ message, writing }: { message: { role: string; content: string }; writing?: boolean }) => (
    <div data-testid="bubble" data-role={message.role} data-writing={writing || undefined}>
      {message.content}
    </div>
  ),
}));

// «Conectar» habla con el host: acá sólo importa que esté en el encabezado y mande la cuenta.
vi.mock("./BotConnectMenu", () => ({
  BotConnectMenu: ({ bot, onChange }: { bot: Bot; onChange: (changes: { mail_accounts: string[] }) => Promise<string | null> }) => (
    <button type="button" onClick={() => void onChange({ mail_accounts: ["lucas@example.com"] })}>
      Conectar {bot.name}
    </button>
  ),
}));

// Las cuentas las lee del host: acá basta con una conectada.
vi.mock("../../app/mailApi", () => ({
  fetchMailStatus: vi.fn(async () => ({
    client_id: "x",
    locked: false,
    accounts: [{ email: "lucas@example.com", status: "ok", connected_at: "" }],
  })),
}));

afterEach(() => {
  cleanup();
  vi.mocked(fetchMailStatus).mockClear();
  localStorage.clear();
});

const ECOBOT: Bot = {
  id: "bot_1",
  name: "Ecobot",
  mission: "Cuidar las plantas del balcón.",
  personality: "",
  eye_style: "ada",
  shell_color: "rojo",
  model: "local",
  effort: "",
  daily_wakeups: 48,
  mail_account: "",
  unread: 0,
  tools: [],
  archived: false,
  created_at: "",
  updated_at: "",
  last_message: "",
  last_at: "",
};

const DRAFT: BotDraft = {
  id: "draft_1",
  name: "Inbox Keeper",
  mission: "Revisar el correo y avisar lo importante.",
  personality: "",
  eye_style: "marvin",
  shell_color: "azul",
  status: "pending",
  bot_id: null,
  created_at: "",
};

function message(seq: number, role: BotMessage["role"], content: string, over: Partial<BotMessage> = {}): BotMessage {
  return { id: `msg_${seq}`, seq, thread_id: "bot_1", role, content, steps: [], status: "ok", error: "", created_at: "", ...over };
}

function api(over: Partial<BotsApi> = {}): BotsApi {
  return {
    available: true,
    listError: null,
    bots: [ECOBOT],
    archived: [],
    drafts: [],
    creator: { id: "daimon", name: "Mr. Bot Boss", last_message: "", last_at: "" },
    activeThread: "bot_1",
    activeBot: ECOBOT,
    selectThread: vi.fn(),
    messages: [],
    proposals: [],
    approveProposal: vi.fn(async () => ({ error: null, reintentable: true })),
    discardProposal: vi.fn(async () => null),
    refreshProposals: vi.fn(async () => true),
    loadingMessages: false,
    streaming: "",
    freshReplyId: null,
    busy: false,
    step: null,
    computerRequest: null,
    turnError: null,
    canRetry: false,
    send: vi.fn(async () => ""),
    queued: [],
    unqueue: vi.fn(),
    retry: vi.fn(async () => undefined),
    confirmDraft: vi.fn(async () => undefined),
    discardDraft: vi.fn(async () => undefined),
    archive: vi.fn(async () => undefined),
    restore: vi.fn(async () => undefined),
    remove: vi.fn(async () => null),
    refresh: vi.fn(async () => undefined),
    reloadThread: vi.fn(async () => undefined),
    markRead: vi.fn(async () => undefined),
    catalog: null,
    refreshModels: vi.fn(),
    settings: null,
    setSettings: vi.fn(async () => undefined),
    updateBot: vi.fn(async () => null),
    ...over,
  };
}

function creator(over: Partial<BotsApi> = {}): BotsApi {
  return api({ activeThread: "daimon", activeBot: null, ...over });
}

function box(): HTMLTextAreaElement {
  return screen.getByRole("textbox") as HTMLTextAreaElement;
}

describe("BotChatView: quién es y cómo se le habla", () => {
  it("tocar el bot abre su ficha, y abrir la computadora la cierra", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ exists: false, state: "sin_crear", control: "bot", request: null, error: null, docker: true }))));
    render(<BotChatView bots={api()} />);
    expect(screen.queryByRole("complementary", { name: /^Ficha de/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: `Ficha de ${ECOBOT.name}` }));
    expect(screen.getByRole("complementary", { name: `Ficha de ${ECOBOT.name}` })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: `Computadora de ${ECOBOT.name}` }));
    expect(screen.queryByRole("complementary", { name: /^Ficha de/ })).toBeNull();
    expect(screen.getByRole("complementary", { name: `Computadora de ${ECOBOT.name}` })).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it("si el bot pide que tomes su computadora, la charla la abre al costado", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ exists: true, state: "apagada", control: "bot", request: null, error: null, docker: true }))));
    const { rerender } = render(<BotChatView bots={api()} />);
    expect(screen.queryByRole("complementary", { name: /^Computadora de/ })).toBeNull();
    rerender(<BotChatView bots={api({ computerRequest: { request: "Poné la clave", at: 1 } })} />);
    expect(screen.getByRole("complementary", { name: `Computadora de ${ECOBOT.name}` })).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it("un bot se presenta con su nombre, su cara y su misión", () => {
    const view = render(<BotChatView bots={api()} />);

    expect(screen.getByRole("heading", { name: "Ecobot" })).toBeTruthy();
    expect(box().placeholder).toBe("Preguntar a Ecobot");
    expect(screen.getByText("Cuidar las plantas del balcón.")).toBeTruthy();
    const faces = [...view.container.querySelectorAll("[data-bot-avatar]")].map((img) => img.getAttribute("src"));
    expect(new Set(faces)).toEqual(new Set(["/retro/logo-ada-rojo-256.webp"]));
  });

  it("el creador es Mr. Bot Boss, con la cara de Daimon elegida en Ajustes", () => {
    const view = render(<BotChatView bots={creator()} />);

    expect(screen.getByRole("heading", { name: "Mr. Bot Boss" })).toBeTruthy();
    expect(box().placeholder).toBe("Preguntar a Mr. Bot Boss");
    expect(view.container.querySelector("[data-brand-mark]")).toBeTruthy();
    expect(view.container.querySelector("[data-bot-avatar]")).toBeNull();
    expect(screen.queryByRole("button", { name: "Archivar" })).toBeNull();
  });

  it("al abrirla relee con qué modelo contesta", () => {
    const bots = creator();
    render(<BotChatView bots={bots} />);
    expect(bots.refreshModels).toHaveBeenCalledTimes(1);
  });

  it("Enter manda el texto limpio y vacía la caja", () => {
    const bots = api();
    render(<BotChatView bots={bots} />);

    fireEvent.change(box(), { target: { value: "  ¿cuándo riego?  " } });
    fireEvent.submit(box().form!);

    expect(bots.send).toHaveBeenCalledWith("¿cuándo riego?");
    expect(box().value).toBe("");
  });

  it("mientras contesta, lo escrito igual se manda: el hook lo deja en fila", () => {
    const bots = api({ busy: true });
    render(<BotChatView bots={bots} />);

    fireEvent.change(box(), { target: { value: "otra cosa" } });
    expect((screen.getByRole("button", { name: "Enviar mensaje" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.submit(box().form!);

    expect(bots.send).toHaveBeenCalledWith("otra cosa");
    expect(box().value).toBe("");
  });

  it("los mensajes en fila se ven con su aviso y se pueden quitar", () => {
    const bots = api({ busy: true, queued: ["primero", "segundo"] });
    render(<BotChatView bots={bots} />);

    const queued = document.querySelectorAll("[data-queued]");
    expect(queued).toHaveLength(2);
    expect(within(queued[1] as HTMLElement).getByText("segundo")).toBeTruthy();
    expect(screen.getAllByText("Sale cuando Ecobot termine")).toHaveLength(2);
    fireEvent.click(within(queued[1] as HTMLElement).getByRole("button", { name: "Quitar" }));
    expect(bots.unqueue).toHaveBeenCalledWith(1);
  });
});

describe("BotChatView: la voz", () => {
  function voice(over: Partial<BotChatVoice> = {}): BotChatVoice {
    return {
      voiceMode: false,
      onToggleVoice: vi.fn(),
      stopVoice: vi.fn(),
      isDictating: false,
      onDictate: vi.fn(),
      setVoiceTarget: vi.fn(),
      bubbleState: "idle",
      bubbleAmplitude: 0,
      ...over,
    };
  }

  it("con la caja vacía están el micrófono y la cara de la voz avanzada", async () => {
    const v = voice();
    render(<BotChatView bots={api()} voice={v} />);
    // La cara recién aparecida no hace caso (ver ARMADO_MS en VoiceEyesButton).
    await act(() => new Promise((r) => setTimeout(r, ARMADO_MS + 50)));

    fireEvent.click(screen.getByRole("button", { name: "Dictar mensaje (voz a texto)" }));
    expect(v.onDictate).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Activar voz" }));
    expect(v.onToggleVoice).toHaveBeenCalledTimes(1);
    // Con texto, la cara deja lugar a Enviar.
    fireEvent.change(box(), { target: { value: "hola" } });
    expect(screen.queryByRole("button", { name: "Activar voz" })).toBeNull();
    expect(screen.getByRole("button", { name: "Enviar mensaje" })).toBeTruthy();
  });

  it("con la voz prendida se ve que está prendida, qué está haciendo y cómo apagarla", () => {
    const v = voice({ voiceMode: true, bubbleState: "listening" });
    const { rerender } = render(<BotChatView bots={api()} voice={v} />);

    const linea = screen.getByText("Voz con Ecobot: te escucho");
    expect(screen.getByRole("button", { name: "Desactivar voz" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(linea.parentElement!).getByRole("button", { name: "Apagar" }));
    expect(v.onToggleVoice).toHaveBeenCalledTimes(1);

    rerender(<BotChatView bots={api()} voice={{ ...v, voiceMode: false }} />);
    expect(screen.queryByText(/Voz con Ecobot/)).toBeNull();
    expect(screen.getByRole("button", { name: "Activar voz" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("un render nuevo no corta la voz: el `voice` de la app cambia en cada render", () => {
    const v = voice({ voiceMode: true });
    const bots = api();
    const { rerender } = render(<BotChatView bots={bots} voice={v} />);
    // Como en la app: `stopVoice` es otra función en cada render (useVoice no memoriza su objeto).
    rerender(<BotChatView bots={bots} voice={{ ...v, stopVoice: vi.fn() }} />);
    rerender(<BotChatView bots={bots} voice={{ ...v, stopVoice: vi.fn() }} />);

    expect(v.stopVoice).not.toHaveBeenCalled();
    expect(v.setVoiceTarget).toHaveBeenCalledTimes(1);
  });

  it("el humo sale sólo mientras escucha", () => {
    const smoke = (v?: ReturnType<typeof voice>) =>
      render(<BotChatView bots={api()} voice={v} />).container.querySelector("[data-voice-smoke]") !== null;
    expect(smoke()).toBe(false);
    expect(smoke(voice())).toBe(false);
    expect(smoke(voice({ isDictating: true }))).toBe(true);
    expect(smoke(voice({ voiceMode: true, bubbleState: "listening" }))).toBe(true);
    expect(smoke(voice({ voiceMode: true, bubbleState: "speaking" }))).toBe(false);
  });

  it("al irse con el dictado prendido, lo apaga: no queda escuchando para una caja que no está", () => {
    const v = voice({ isDictating: true });
    const { unmount } = render(<BotChatView bots={api()} voice={v} />);
    unmount();
    expect(v.onDictate).toHaveBeenCalledTimes(1);
  });

  it("la voz avanzada le habla al bot mientras la charla está abierta", async () => {
    const v = voice({ voiceMode: true });
    const bots = api({ send: vi.fn(async () => "Regá a la tarde.") });
    const { unmount } = render(<BotChatView bots={bots} voice={v} />);

    const target = vi.mocked(v.setVoiceTarget).mock.calls[0]?.[0];
    if (!target) throw new Error("no se registró la voz del bot");
    await expect(target("¿cuándo riego?")).resolves.toBe("Regá a la tarde.");
    expect(bots.send).toHaveBeenCalledWith("¿cuándo riego?");

    // Al irse, la voz vuelve al chat y se apaga: no queda hablándole a nadie a escondidas.
    unmount();
    expect(v.setVoiceTarget).toHaveBeenLastCalledWith(null);
    expect(v.stopVoice).toHaveBeenCalledTimes(1);
  });
});

describe("BotChatView: el ancho", () => {
  it("la línea del header cruza la ventana y la charla queda en su columna", () => {
    render(<BotChatView bots={api({ messages: [message(1, "user", "hola")] })} />);
    const header = screen.getByRole("banner");
    expect(header.parentElement!.className).not.toMatch(/max-w-/);
    expect(header.className).toContain("border-b");
    const column = screen.getByText("hola").closest("[data-bot-column]");
    expect(column?.className).toContain("max-w-3xl");
    expect(column?.className).toContain("mx-auto");
    // La barra de desplazamiento va al borde de la ventana, no de la columna.
    expect(column?.parentElement?.hasAttribute("data-bot-scroll")).toBe(true);
  });
});

describe("BotChatView: la charla", () => {
  it("dibuja los mensajes en orden, con las marcas del sistema aparte", () => {
    render(
      <BotChatView
        bots={creator({
          messages: [
            message(1, "user", "haceme un bot de correo"),
            message(2, "assistant", "Te preparé la ficha."),
            message(3, "event", "Bot creado: Inbox Keeper"),
          ],
        })}
      />,
    );

    expect(screen.getAllByTestId("bubble").map((node) => [node.dataset.role, node.textContent])).toEqual([
      ["user", "haceme un bot de correo"],
      ["assistant", "Te preparé la ficha."],
    ]);
    expect(screen.getByText("Bot creado: Inbox Keeper")).toBeTruthy();
  });

  it("muestra lo que va escribiendo", async () => {
    render(<BotChatView bots={api({ busy: true, streaming: "Regalas los ju", messages: [message(1, "user", "¿cuándo riego?")] })} />);

    // Se escribe de a poco: primero aparece la burbuja, y el texto termina de llegar enseguida.
    await waitFor(() =>
      expect(screen.getAllByTestId("bubble").map((node) => node.textContent)).toEqual(["¿cuándo riego?", "Regalas los ju"]),
    );
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("antes del primer texto dice que está pensando, o qué herramienta usa", () => {
    const view = render(<BotChatView bots={api({ busy: true })} />);
    expect(screen.getByRole("status").textContent).toBe("Pensando…");

    view.rerender(<BotChatView bots={api({ busy: true, step: "editar_bot" })} />);
    expect(screen.getByRole("status").textContent).toBe("Cambiando…");

    view.rerender(<BotChatView bots={creator({ busy: true, step: "crear_bot" })} />);
    expect(screen.getByRole("status").textContent).toBe("Preparando la ficha…");
  });

  it("un turno fallido muestra el motivo y deja reintentar", () => {
    const bots = api({
      canRetry: true,
      messages: [message(1, "user", "¿estás?"), message(2, "assistant", "", { status: "failed", error: "el proveedor respondió 500" })],
    });
    render(<BotChatView bots={bots} />);

    expect(screen.getByRole("alert").textContent).toContain("el proveedor respondió 500");
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(bots.retry).toHaveBeenCalledTimes(1);
  });

  it("un mensaje sin respuesta también se puede reintentar", () => {
    const bots = api({ canRetry: true, messages: [message(1, "user", "¿hay alguien?")] });
    render(<BotChatView bots={bots} />);

    expect(screen.getByRole("alert").textContent).toContain("Quedó sin respuesta.");
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(bots.retry).toHaveBeenCalledTimes(1);
  });

  it("un fallo viejo, ya seguido de otra respuesta, no ofrece reintentar", () => {
    render(
      <BotChatView
        bots={api({
          canRetry: false,
          messages: [
            message(1, "user", "uno"),
            message(2, "assistant", "", { status: "failed", error: "boom" }),
            message(3, "user", "dos"),
            message(4, "assistant", "ahora sí"),
          ],
        })}
      />,
    );

    expect(screen.queryByRole("button", { name: "Reintentar" })).toBeNull();
  });

  it("un rechazo del host queda a la vista", () => {
    render(<BotChatView bots={api({ turnError: "este bot todavía está contestando" })} />);

    expect(screen.getByRole("alert").textContent).toBe("este bot todavía está contestando");
  });
});

describe("BotChatView: fichas", () => {
  it("la ficha muestra lo que va a ser el bot y se confirma con un botón", () => {
    const bots = creator({ drafts: [DRAFT] });
    const view = render(<BotChatView bots={bots} />);
    const card = screen.getByRole("region", { name: "Ficha de Inbox Keeper" });

    expect(within(card).getByText("Revisar el correo y avisar lo importante.")).toBeTruthy();
    expect(view.container.querySelector("[data-bot-avatar]")?.getAttribute("src")).toBe("/retro/logo-marvin-azul-256.webp");
    fireEvent.click(within(card).getByRole("button", { name: "Crear bot" }));
    expect(bots.confirmDraft).toHaveBeenCalledWith("draft_1");
    expect(bots.discardDraft).not.toHaveBeenCalled();
  });

  it("descartar no crea nada", () => {
    const bots = creator({ drafts: [DRAFT] });
    render(<BotChatView bots={bots} />);

    fireEvent.click(screen.getByRole("button", { name: "Descartar" }));

    expect(bots.discardDraft).toHaveBeenCalledWith("draft_1");
    expect(bots.confirmDraft).not.toHaveBeenCalled();
  });

  it("las fichas sólo se muestran en el hilo del creador", () => {
    render(<BotChatView bots={api({ drafts: [DRAFT] })} />);

    expect(screen.queryByRole("region", { name: "Ficha de Inbox Keeper" })).toBeNull();
  });

  it("mientras Daimon contesta la ficha no se puede resolver", () => {
    render(<BotChatView bots={creator({ drafts: [DRAFT], busy: true })} />);

    expect((screen.getByRole("button", { name: "Crear bot" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("BotChatView: correos propuestos", () => {
  const PROPUESTA = {
    id: "prop_1",
    thread_id: "bot_1",
    kind: "new" as const,
    account: "lucas@example.com",
    to: "marta@example.com",
    cc: [],
    subject: "Factura de octubre",
    body: "Hola Marta.",
    responder_a: null,
    reply_subject: null,
    detail: "",
    status: "pending" as const,
    expires_at: "2099-01-01T00:00:00+00:00",
    payload_hash: "e".repeat(64),
    created_at: "2026-11-01T10:00:00+00:00",
  };

  it("el correo propuesto aparece en la charla del bot, después de los mensajes", () => {
    render(<BotChatView bots={api({ messages: [message(1, "assistant", "Lo preparo.")], proposals: [PROPUESTA] })} />);

    const card = screen.getByRole("region", { name: "Correo propuesto a marta@example.com" });
    expect(within(card).getByText("Factura de octubre")).toBeTruthy();
    expect(within(card).getByText("Hola Marta.")).toBeTruthy();
  });

  it("un correo de ayer queda en su momento de la charla, no debajo de lo que se habló hoy", () => {
    const ayer = [
      message(1, "user", "mandale la factura", { created_at: "2026-11-01T09:59:00+00:00" }),
      message(2, "assistant", "Te dejé la propuesta.", { created_at: "2026-11-01T10:00:05+00:00" }),
    ];
    const hoy = [
      message(3, "user", "¿me puchás?", { created_at: "2026-11-02T18:48:00+00:00" }),
      message(4, "assistant", "No sé qué es puchar.", { created_at: "2026-11-02T18:48:10+00:00" }),
    ];
    render(<BotChatView bots={api({ messages: [...ayer, ...hoy], proposals: [{ ...PROPUESTA, status: "done" as const }] })} />);

    const card = screen.getByRole("region", { name: "Correo propuesto a marta@example.com" });
    const [antes, despues] = [screen.getByText("mandale la factura"), screen.getByText("Te dejé la propuesta.")];
    expect(antes.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card.compareDocumentPosition(despues) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card.compareDocumentPosition(screen.getByText("¿me puchás?")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("un mensaje sin hora no se lleva las tarjetas para arriba", () => {
    render(<BotChatView bots={api({ messages: [message(1, "assistant", "Lo preparo.")], proposals: [PROPUESTA] })} />);

    const card = screen.getByRole("region", { name: "Correo propuesto a marta@example.com" });
    expect(screen.getByText("Lo preparo.").compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("BotChatView: la respuesta se escribe de a poco", () => {
  const RESPUESTA = "Mañana tenés dentista a las diez y después la reunión con Nacho en la oficina.";

  it("la respuesta que llegó de un saque se va escribiendo hasta quedar entera", async () => {
    const reply = message(2, "assistant", RESPUESTA);
    render(<BotChatView bots={api({ messages: [message(1, "user", "¿qué tengo?"), reply], freshReplyId: reply.id })} />);

    const bubble = () => screen.getAllByTestId("bubble")[1]!.textContent ?? "";
    const writing = () => screen.getAllByTestId("bubble").map((each) => each.dataset.writing ?? "");
    expect(bubble().length).toBeLessThan(RESPUESTA.length);
    // Lo que todavía no se ve no es que se cortó.
    expect(writing()).toEqual(["", "true"]);
    // Con margen: el segundo por defecto no alcanza con la máquina cargada (9/12, suite entera).
    await waitFor(() => expect(bubble()).toBe(RESPUESTA), { timeout: 5000 });
    expect(writing()).toEqual(["", ""]);
  });

  it("la que está llegando se está escribiendo", () => {
    render(<BotChatView bots={api({ messages: [message(1, "user", "¿qué tengo?")], busy: true, streaming: RESPUESTA })} />);

    expect(screen.getAllByTestId("bubble").map((each) => each.dataset.writing ?? "")).toEqual(["", "true"]);
  });

  it("una respuesta vieja se muestra entera de una", () => {
    render(<BotChatView bots={api({ messages: [message(1, "user", "¿qué tengo?"), message(2, "assistant", RESPUESTA)] })} />);

    expect(screen.getAllByTestId("bubble")[1]!.textContent).toBe(RESPUESTA);
  });
});

describe("BotChatView: archivo y host caído", () => {
  it("archivar pide archivar ese bot", () => {
    const bots = api();
    render(<BotChatView bots={bots} />);

    fireEvent.click(screen.getByRole("button", { name: "Archivar" }));

    expect(bots.archive).toHaveBeenCalledWith("bot_1");
  });

  it("lo que usa el bot se elige en «Conectar», y un bot archivado no lo ofrece", () => {
    const bots = api();
    const { unmount } = render(<BotChatView bots={bots} />);

    fireEvent.click(screen.getByRole("button", { name: "Conectar Ecobot" }));
    expect(bots.updateBot).toHaveBeenCalledWith("bot_1", { mail_accounts: ["lucas@example.com"] });
    unmount();

    render(<BotChatView bots={api({ activeBot: { ...ECOBOT, archived: true } })} />);
    expect(screen.queryByRole("button", { name: "Conectar Ecobot" })).toBeNull();
  });

  it("un bot archivado se puede leer y restaurar, pero no escribirle", () => {
    const bots = api({ activeBot: { ...ECOBOT, archived: true }, messages: [message(1, "user", "hola")] });
    render(<BotChatView bots={bots} />);

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getAllByTestId("bubble")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Restaurar" }));
    expect(bots.restore).toHaveBeenCalledWith("bot_1");
    expect(screen.queryByRole("button", { name: "Archivar" })).toBeNull();
  });

  it("con el host caído lo dice y deja reintentar", () => {
    const bots = api({ available: false, listError: "No se pudieron cargar los bots" });
    render(<BotChatView bots={bots} />);

    expect(screen.getByText("No se pudieron cargar los bots")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(bots.refresh).toHaveBeenCalledTimes(1);
  });
});

describe("BotChatView: lo que encontró la revisión", () => {
  it("mientras no se sabe qué bot es, no se le puede escribir", () => {
    // La lista todavía no cargó: no se sabe si existe ni si está archivado.
    const bots = api({ available: null, activeBot: null, bots: [] });
    render(<BotChatView bots={bots} />);

    expect(box().disabled).toBe(true);
    fireEvent.change(box(), { target: { value: "hola" } });
    fireEvent.submit(box().form!);
    expect(bots.send).not.toHaveBeenCalled();
  });

  function scroller(container: HTMLElement): HTMLElement {
    const node = container.querySelector<HTMLElement>("[data-bot-scroll]")!;
    Object.defineProperty(node, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(node, "clientHeight", { configurable: true, value: 300 });
    return node;
  }

  it("si la persona subió a leer, lo que llega no la devuelve al fondo", () => {
    const history = [message(1, "user", "contame"), message(2, "assistant", "largo")];
    const view = render(<BotChatView bots={api({ messages: history })} />);
    const node = scroller(view.container);

    node.scrollTop = 100;
    fireEvent.scroll(node);
    view.rerender(<BotChatView bots={api({ messages: history, busy: true, streaming: "sigo escribiendo" })} />);

    expect(node.scrollTop).toBe(100);
  });

  it("si estaba al fondo, sigue al fondo mientras llega texto", () => {
    const history = [message(1, "user", "contame")];
    const view = render(<BotChatView bots={api({ messages: history })} />);
    const node = scroller(view.container);

    node.scrollTop = 680;
    fireEvent.scroll(node);
    view.rerender(<BotChatView bots={api({ messages: history, busy: true, streaming: "sigo escribiendo" })} />);

    expect(node.scrollTop).toBe(1000);
  });

  it("al mandar un mensaje vuelve al fondo aunque estuviera leyendo arriba", () => {
    const history = [message(1, "user", "contame"), message(2, "assistant", "largo")];
    const bots = api({ messages: history });
    const view = render(<BotChatView bots={bots} />);
    const node = scroller(view.container);
    node.scrollTop = 100;
    fireEvent.scroll(node);

    fireEvent.change(box(), { target: { value: "otra" } });
    fireEvent.submit(box().form!);
    view.rerender(<BotChatView bots={api({ messages: [...history, message(3, "user", "otra")], busy: true })} />);

    expect(node.scrollTop).toBe(1000);
  });

  it("al abrir otro bot arranca al fondo", () => {
    const view = render(<BotChatView bots={api({ messages: [message(1, "user", "contame")] })} />);
    const node = scroller(view.container);
    node.scrollTop = 100;
    fireEvent.scroll(node);

    view.rerender(
      <BotChatView bots={api({ activeThread: "bot_2", activeBot: { ...ECOBOT, id: "bot_2" }, messages: [message(9, "user", "otro hilo")] })} />,
    );

    expect(node.scrollTop).toBe(1000);
  });
});

describe("BotChatView: el nombre del creador", () => {
  it("es el que manda el host, no uno fijo de la pantalla", () => {
    render(<BotChatView bots={creator({ creator: { id: "daimon", name: "Jefe de Bots", last_message: "", last_at: "" } })} />);

    expect(screen.getByRole("heading", { name: "Jefe de Bots" })).toBeTruthy();
  });

  it("mientras la lista no cargó usa el nombre de siempre", () => {
    render(<BotChatView bots={creator({ creator: null })} />);

    expect(screen.getByRole("heading", { name: "Mr. Bot Boss" })).toBeTruthy();
  });
});

describe("BotChatView: lo nuevo (pieza 4)", () => {
  it("abrir la charla de un bot con algo nuevo la marca leída", () => {
    const markRead = vi.fn(async () => undefined);
    render(<BotChatView bots={api({ bots: [{ ...ECOBOT, unread: 2 }], activeBot: { ...ECOBOT, unread: 2 }, markRead })} />);

    expect(markRead).toHaveBeenCalledWith("bot_1");
  });

  it("sin nada nuevo no la marca", () => {
    const markRead = vi.fn(async () => undefined);
    render(<BotChatView bots={api({ markRead })} />);

    expect(markRead).not.toHaveBeenCalled();
  });
});

describe("BotChatView: la caja, en el orden de la del teléfono", () => {
  const PNG = "iVBORw0KGgo=";
  const foto = (type = "image/png", name = "planta.png") => new File([Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0))], name, { type });
  const elegir = (file: File) => fireEvent.change(screen.getByLabelText("Elegir una foto"), { target: { files: [file] } });

  it("con qué piensa se elige dentro de la caja, no en el encabezado", () => {
    const view = render(<BotChatView bots={api()} />);

    const modelo = screen.getByRole("button", { name: /Modelo de Ecobot/ });
    expect(modelo.closest("form")).toBe(box().form);
    expect(view.container.querySelector("header")!.contains(modelo)).toBe(false);
  });

  it("el + queda a la izquierda, antes que el modelo y que mandar", () => {
    render(<BotChatView bots={api()} />);
    fireEvent.change(box(), { target: { value: "hola" } });

    const orden = [...box().form!.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent);
    const lugar = (texto: RegExp) => orden.findIndex((label) => texto.test(label ?? ""));
    expect(lugar(/Adjuntar una foto/)).toBeGreaterThanOrEqual(0);
    expect(lugar(/Adjuntar una foto/)).toBeLessThan(lugar(/Modelo de Ecobot/));
    expect(lugar(/Modelo de Ecobot/)).toBeLessThan(lugar(/Enviar mensaje/));
  });

  it("la foto elegida se ve arriba del texto y viaja con el mensaje", async () => {
    const bots = api();
    render(<BotChatView bots={bots} />);

    elegir(foto());
    const mini = (await screen.findByAltText("Foto adjunta")) as HTMLImageElement;
    expect(mini.src).toBe(`data:image/png;base64,${PNG}`);
    fireEvent.change(box(), { target: { value: "¿qué planta es?" } });
    fireEvent.submit(box().form!);

    expect(bots.send).toHaveBeenCalledWith("¿qué planta es?", `data:image/png;base64,${PNG}`);
    // Mandada, la caja queda limpia: la foto no se va con el mensaje siguiente.
    expect(screen.queryByAltText("Foto adjunta")).toBeNull();
    expect(box().value).toBe("");
  });

  it("una foto sola también se manda, y se puede quitar antes", async () => {
    const bots = api();
    render(<BotChatView bots={bots} voice={undefined} />);

    elegir(foto());
    await screen.findByAltText("Foto adjunta");
    fireEvent.click(screen.getByRole("button", { name: "Quitar la foto" }));
    expect(screen.queryByAltText("Foto adjunta")).toBeNull();
    fireEvent.submit(box().form!);
    expect(bots.send).not.toHaveBeenCalled();

    elegir(foto("image/jpeg", "otra.jpg"));
    await screen.findByAltText("Foto adjunta");
    fireEvent.submit(box().form!);
    expect(bots.send).toHaveBeenCalledWith("", `data:image/jpeg;base64,${PNG}`);
  });

  it("lo que el host no acepta no se adjunta, y dice por qué", async () => {
    render(<BotChatView bots={api()} />);

    elegir(foto("image/gif", "baile.gif"));
    expect((await screen.findByRole("alert")).textContent).toContain("PNG, JPEG o WebP");
    expect(screen.queryByAltText("Foto adjunta")).toBeNull();

    const pesada = foto();
    Object.defineProperty(pesada, "size", { value: 8 * 1024 * 1024 + 1 });
    elegir(pesada);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("8 MB"));
    expect(screen.queryByAltText("Foto adjunta")).toBeNull();
  });

  it("con el bot contestando la foto no sale: se queda en la caja", async () => {
    const bots = api({ busy: true });
    render(<BotChatView bots={bots} />);

    elegir(foto());
    await screen.findByAltText("Foto adjunta");
    fireEvent.change(box(), { target: { value: "mirá esto" } });
    const enviar = screen.getByRole("button", { name: "Enviar mensaje" }) as HTMLButtonElement;
    expect(enviar.disabled).toBe(true);
    expect(enviar.title).toContain("La foto sale cuando Ecobot termine");
    fireEvent.submit(box().form!);

    expect(bots.send).not.toHaveBeenCalled();
    expect(screen.getByAltText("Foto adjunta")).toBeTruthy();
    expect(box().value).toBe("mirá esto");
  });

  it("la foto es de esta charla: al abrir otro bot no lo sigue", async () => {
    const view = render(<BotChatView bots={api()} />);
    elegir(foto());
    await screen.findByAltText("Foto adjunta");

    view.rerender(<BotChatView bots={creator()} />);

    expect(screen.queryByAltText("Foto adjunta")).toBeNull();
  });
});
