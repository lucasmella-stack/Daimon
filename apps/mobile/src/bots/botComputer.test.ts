import { describe, expect, it } from "vitest";

import { childPath, computerLabel, createBotComputerClient, placeOptions, readableAsText } from "./botComputer";

function client(responses: Array<{ status: number; body: unknown }>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift()!;
    return new Response(JSON.stringify(next.body), { status: next.status });
  };
  return { calls, api: createBotComputerClient({ baseUrl: () => "http://pc:8195", headers: () => ({ Authorization: "Bearer t" }), fetch }) };
}

describe("La carpeta del bot desde el teléfono", () => {
  it("lista una carpeta con la llave del teléfono y la ruta escapada", async () => {
    const { calls, api } = client([{ status: 200, body: { path: "Descargas", files: [{ name: "a b.pdf", type: "file", size: 3, modified: 1 }] } }]);
    const files = await api.list("bot/1", "Descargas/mis cosas");
    expect(files.map((f) => f.name)).toEqual(["a b.pdf"]);
    expect(calls[0]!.url).toBe("http://pc:8195/v1/bots/bot%2F1/computer/files?path=Descargas%2Fmis%20cosas");
    expect((calls[0]!.init!.headers as Record<string, string>).Authorization).toBe("Bearer t");
  });

  it("encender y apagar van por POST con JSON, como pide el host", async () => {
    const { calls, api } = client([{ status: 200, body: { exists: true, state: "apagada", error: null } }]);
    await api.stop("b");
    expect(calls[0]!.init!.method).toBe("POST");
    expect((calls[0]!.init!.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
  });

  it("pide el pase del escritorio con el bot y devuelve la ruta de la puerta", async () => {
    const { calls, api } = client([{ status: 200, body: { pass: "p", path: "/pantalla/?pase=p" } }]);
    expect(await api.screenPass("bot_1")).toBe("/pantalla/?pase=p");
    expect(calls[0]!.url).toBe("http://pc:8195/v1/phone/screen-pass");
    expect(calls[0]!.init!.method).toBe("POST");
    expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({ bot: "bot_1" });
  });

  it("toma y devuelve el control por la ruta del host", async () => {
    const { calls, api } = client([{ status: 200, body: { control: "persona" } }]);
    expect((await api.setControl("bot_1", true)).control).toBe("persona");
    expect(calls[0]!.url).toBe("http://pc:8195/v1/bots/bot_1/computer/control");
    expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({ person: true });
  });

  it("la crea donde se eligió: la PC va en null y sin Docker no se ofrece", async () => {
    const servers = [{ id: "srv_1", name: "casa", address: "yo@casa:22" }];
    expect(placeOptions({ local: true, servers })).toEqual([{ id: null, name: "Esta PC" }, { id: "srv_1", name: "casa" }]);
    expect(placeOptions({ local: false, servers })).toEqual([{ id: "srv_1", name: "casa" }]);
    const { calls, api } = client([{ status: 200, body: { state: "creando" } }]);
    await api.create("bot_1", "srv_1");
    expect([calls[0]!.init!.method, calls[0]!.url]).toEqual(["POST", "http://pc:8195/v1/bots/bot_1/computer"]);
    expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({ server: "srv_1" });
  });

  it("la bóveda guarda por el cuerpo del pedido, nunca en la dirección, y borra por id", async () => {
    const saved = { id: "e/1", name: "LinkedIn", site: "linkedin.com", user: "yo" };
    const { calls, api } = client([
      { status: 201, body: saved },
      { status: 200, body: { entries: [saved] } },
      { status: 200, body: saved },
      { status: 200, body: { ok: true } },
    ]);
    await api.addToVault("bot_1", { name: "LinkedIn", site: "linkedin.com", user: "yo", secret: "s3creta" });
    expect(await api.vault("bot_1")).toEqual([saved]);
    await api.editInVault("bot_1", "e/1", { name: "LinkedIn", site: "linkedin.com", user: "otro", secret: "" });
    await api.removeFromVault("bot_1", "e/1");
    expect(calls.map((c) => [c.init?.method ?? "GET", c.url.replace("http://pc:8195", "")])).toEqual([
      ["POST", "/v1/bots/bot_1/vault"],
      ["GET", "/v1/bots/bot_1/vault"],
      ["PATCH", "/v1/bots/bot_1/vault/e%2F1"],
      ["DELETE", "/v1/bots/bot_1/vault/e%2F1"],
    ]);
    expect(JSON.parse(String(calls[0]!.init!.body)).secret).toBe("s3creta");
  });

  it("dice lo que contestó el host cuando no se puede", async () => {
    const { api } = client([{ status: 409, body: { detail: "Para ver sus archivos la computadora tiene que estar encendida." } }]);
    await expect(api.list("b", "")).rejects.toThrow("tiene que estar encendida");
  });

  it("sin cuerpo útil, un error que se entiende", async () => {
    const { api } = client([{ status: 500, body: null }]);
    await expect(api.status("b")).rejects.toThrow("No se pudo leer su computadora.");
  });

  it("sólo abre como texto lo que es texto y chico", () => {
    expect(readableAsText({ name: "notas.md", type: "file", size: 10, modified: 0 })).toBe(true);
    expect(readableAsText({ name: "foto.jpg", type: "file", size: 10, modified: 0 })).toBe(false);
    expect(readableAsText({ name: "log.txt", type: "file", size: 10_000_000, modified: 0 })).toBe(false);
    expect(readableAsText({ name: "x.txt", type: "dir", size: 0, modified: 0 })).toBe(false);
  });

  it("arma rutas y dice el estado", () => {
    expect(childPath("", "Descargas")).toBe("Descargas");
    expect(childPath("Descargas", "a.pdf")).toBe("Descargas/a.pdf");
    expect(computerLabel({ exists: true, state: "encendida", error: null, control: "bot", request: null }).on).toBe(true);
    expect(computerLabel({ exists: true, state: "apagada", error: null, control: "bot", request: null }).on).toBe(false);
    expect(computerLabel(null).on).toBe(false);
  });
});
