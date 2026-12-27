import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ Platform: { OS: "android" } }));
vi.mock("expo-secure-store", () => ({}));
const expoFetch = vi.fn();
vi.mock("expo/fetch", () => ({ fetch: (...args: unknown[]) => expoFetch(...args) }));
vi.mock("expo-crypto", () => ({ getRandomValues: (a: Uint8Array<ArrayBuffer>) => globalThis.crypto.getRandomValues(a) }));

const { parsePairingQr, parsePastedPairing, redeemQr } = await import("./pairing");

const qr = (data: unknown) => JSON.stringify(data);

describe("parsePairingQr", () => {
  it("lee el QR del escritorio y saca las barras del final de la dirección", () => {
    expect(parsePairingQr(qr({ daimon: 1, url: "http://100.64.0.10:8195//", code: "abc" }))).toEqual({
      url: "http://100.64.0.10:8195",
      code: "abc",
    });
  });

  it.each([
    ["otra versión", qr({ daimon: 2, url: "http://pc:8190", code: "abc" })],
    ["sin código", qr({ daimon: 1, url: "http://pc:8190", code: "" })],
    ["un esquema que no es web", qr({ daimon: 1, url: "file:///etc/passwd", code: "abc" })],
    ["una dirección que no es dirección", qr({ daimon: 1, url: "no es url", code: "abc" })],
    ["un QR cualquiera", "https://ejemplo.com"],
  ])("rechaza %s", (_name, text) => {
    expect(parsePairingQr(text)).toBeNull();
  });
});

describe("parsePastedPairing", () => {
  const text = qr({ daimon: 1, url: "http://100.64.0.10:8195", code: "abc" });
  const expected = { url: "http://100.64.0.10:8195", code: "abc" };

  it("lee el mismo texto del QR pegado a mano", () => {
    expect(parsePastedPairing(text)).toEqual(expected);
  });

  it("aguanta los espacios y renglones que quedan al copiar de un chat", () => {
    expect(parsePastedPairing(`\n  ${text} \n`)).toEqual(expected);
  });

  it("aguanta las comillas curvas que ponen algunos teclados y chats", () => {
    expect(parsePastedPairing(text.replace(/"/g, "\u201c").replace(/\u201c(?=[:,}])/g, "\u201d"))).toEqual(expected);
  });

  it("rechaza lo que no es el código de Daimon", () => {
    expect(parsePastedPairing("hola")).toBeNull();
    expect(parsePastedPairing("")).toBeNull();
  });
});

describe("redeemQr", () => {
  afterEach(() => vi.unstubAllGlobals());

  const respond = (status: number, body: unknown) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })),
    );

  it("canjea el código y guarda la dirección del QR con la llave que dio la puerta", async () => {
    respond(200, { token: "llave", device: { id: "dev_1", name: "S23" } });
    await expect(redeemQr({ url: "http://pc:8195", code: "abc" }, "S23")).resolves.toEqual({
      url: "http://pc:8195",
      token: "llave",
      deviceId: "dev_1",
      name: "S23",
    });
    expect(fetch).toHaveBeenCalledWith("http://pc:8195/v1/phone/pair", expect.objectContaining({ method: "POST" }));
  });

  it("con un código vencido muestra el motivo que da la puerta", async () => {
    respond(400, { detail: "El código venció." });
    await expect(redeemQr({ url: "http://pc:8195", code: "abc" }, "S23")).rejects.toThrow("El código venció.");
  });

  it("una respuesta que no es JSON dice el código HTTP", async () => {
    respond(502, "<html>bad gateway</html>");
    await expect(redeemQr({ url: "http://pc:8195", code: "abc" }, "S23")).rejects.toThrow("HTTP 502");
  });

  it("un 200 sin llave no cuenta como emparejado", async () => {
    respond(200, { device: { id: "dev_1", name: "S23" } });
    await expect(redeemQr({ url: "http://pc:8195", code: "abc" }, "S23")).rejects.toThrow("HTTP 200");
  });

  it("si no llega a la computadora, dice que revise la red", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Network request failed"))));
    await expect(redeemQr({ url: "http://pc:8195", code: "abc" }, "S23")).rejects.toThrow(/No llego a la computadora/);
  });

  it("sin relevo, una PC que no contesta no deja la pantalla de conectar esperando para siempre", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))),
      ),
    );
    const pending = expect(redeemQr({ url: "http://pc:8195", code: "abc" }, "S23")).rejects.toThrow(/No llego a la computadora/);
    await vi.advanceTimersByTimeAsync(20_000);
    await pending;
    vi.useRealTimers();
  });
});

// El QR con el relevo: además de la casa, adónde ir desde afuera y la llave
// pública de la PC para cifrarle.
const PK = "pOCSkrZRwni5dyxWn1+puxPZBrRqtoyd+dwrRAn4ogk=";
const PC = "1a92f23852dc908d97316a3b13578281";
const v2 = { daimon: 2, url: "http://192.168.1.135:8190", code: "abc", relay: "https://relevo.daimon.soy", pc: PC, pk: PK };

describe("el QR con el relevo", () => {
  it("lee el qr 2", () => {
    expect(parsePairingQr(qr(v2))).toEqual({
      url: "http://192.168.1.135:8190",
      code: "abc",
      relay: "https://relevo.daimon.soy",
      pc: PC,
      pk: PK,
    });
  });

  it("el qr 2 puede no traer la casa", () => {
    const { url: _url, ...lejos } = v2;
    expect(parsePairingQr(qr(lejos))).toEqual({ url: "", code: "abc", relay: "https://relevo.daimon.soy", pc: PC, pk: PK });
  });

  it("rechaza un qr 2 con el relevo sin cifrar o una llave rota", () => {
    expect(parsePairingQr(qr({ ...v2, relay: "http://relevo.daimon.soy" }))).toBeNull();
    expect(parsePairingQr(qr({ ...v2, pk: "corta" }))).toBeNull();
    expect(parsePairingQr(qr({ ...v2, pc: "no-hex" }))).toBeNull();
  });

  it("el qr 1 sigue andando", () => {
    expect(parsePairingQr(qr({ daimon: 1, url: "http://pc:8195", code: "abc" }))).toEqual({ url: "http://pc:8195", code: "abc" });
  });

  it("el canje va cifrado por el relevo si la casa no contesta", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Network request failed"))));
    const relay = vi.fn(async (..._args: unknown[]): Promise<Response> => {
      throw new Error("relevo de mentira");
    });
    vi.doMock("../relay/transport", async (orig) => ({ ...(await orig<object>()), relayFetch: relay }));
    vi.resetModules();
    const fresh = await import("./pairing");
    relay.mockResolvedValueOnce(new Response(JSON.stringify({ token: "llave", device: { id: "dev_1", name: "S23" } })));
    const parsed = fresh.parsePairingQr(qr(v2))!;
    await expect(fresh.redeemQr(parsed, "S23")).resolves.toEqual({
      url: "http://192.168.1.135:8190",
      token: "llave",
      deviceId: "dev_1",
      name: "S23",
      relay: "https://relevo.daimon.soy",
      pc: PC,
      pk: PK,
    });
    const [pairing, path, init] = relay.mock.calls[0] as unknown as [{ pk: string }, string, RequestInit];
    expect(pairing.pk).toBe(PK);
    expect(path).toBe("/v1/phone/pair");
    expect(JSON.parse(init.body as string)).toEqual({ code: "abc", name: "S23" });
    vi.doUnmock("../relay/transport");
    vi.unstubAllGlobals();
  });
});
