import { describe, expect, it, vi } from "vitest";
import { botNotices, createConnectClient, type Bot } from "@daimon/core";

function client(answer: unknown, status = 200) {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(answer), { status }));
  return { fetch, connect: createConnectClient({ baseUrl: "http://pc", headers: () => ({ Authorization: "Bearer x" }), fetch: fetch as never }) };
}

describe("«Conectar» pide la conexión a la PC", () => {
  it("un servicio que inicia sesión se termina en el navegador de la PC", async () => {
    const { fetch, connect } = client({ status: "waiting", auth_url: "https://notion.so/oauth?state=x", opened: true });
    expect(await connect.service("notion")).toEqual({ kind: "on-pc", opened: true });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("http://pc/v1/mcp/servers/notion/connect");
    expect(init).toMatchObject({ method: "POST", headers: { Authorization: "Bearer x" } });
  });

  it("GitHub da un código, y sólo se abre una página https", async () => {
    const code = { status: "waiting", user_code: "AB-12", opened: true };
    expect(await client({ ...code, auth_url: "https://github.com/login/device" }).connect.service("github")).toEqual({
      kind: "code",
      code: "AB-12",
      url: "https://github.com/login/device",
    });
    expect((await client({ ...code, auth_url: "intent://x" }).connect.service("github")).kind).toBe("on-pc");
  });

  it("lo que no pide cuenta queda conectado, y un rechazo se cuenta con las palabras de la PC", async () => {
    expect(await client({ status: "connected", tools: [] }).connect.service("deepwiki")).toEqual({ kind: "connected" });
    await expect(client({ detail: "Falta el cliente de Google." }, 409).connect.mail("gmail")).rejects.toThrow("Falta el cliente de Google.");
  });

  it("cada correo va a su ruta y un servidor nuevo viaja con su dirección", async () => {
    const outlook = client({ auth_url: "https://login.microsoftonline.com", opened: false });
    expect(await outlook.connect.mail("outlook")).toEqual({ kind: "on-pc", opened: false });
    expect(outlook.fetch.mock.calls[0]![0]).toBe("http://pc/v1/mail/imap/outlook");
    const added = client({ id: "srv-1" });
    expect(await added.connect.addServer(" https://mcp.example.com ")).toBe("srv-1");
    expect(JSON.parse(String(added.fetch.mock.calls[0]![1]!.body)).url).toBe("https://mcp.example.com");
  });
});

const bot = (over: Partial<Bot>): Bot => ({ id: "b1", name: "Ecobot", archived: false, unread: 0, last_message: "", ...over }) as Bot;

describe("cuándo avisa un bot", () => {
  const before = [bot({})];
  const after = [bot({ unread: 1, last_message: "Terminé:\n\n12 invitaciones" })];

  it("cuando dijo algo nuevo, en una línea", () => {
    expect(botNotices(before, after)).toEqual([{ botId: "b1", title: "Ecobot", body: "Terminé: 12 invitaciones" }]);
  });

  it("no al abrir la app, ni dos veces por lo mismo, ni con su charla a la vista", () => {
    expect(botNotices(null, after)).toEqual([]);
    expect(botNotices(after, after)).toEqual([]);
    expect(botNotices(before, after, "b1")).toEqual([]);
  });

  it("no con los avisos apagados ni archivado; un host viejo, que no los manda, avisa", () => {
    expect(botNotices(before, [{ ...after[0]!, notify: false }])).toEqual([]);
    expect(botNotices(before, [{ ...after[0]!, archived: true }])).toEqual([]);
    expect(botNotices(before, [{ ...after[0]!, notify: undefined }])).toHaveLength(1);
  });
});
