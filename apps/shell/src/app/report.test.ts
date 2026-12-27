import { describe, expect, it, vi } from "vitest";

import {
  canSendReport,
  hidePrivate,
  prepareReport,
  REPORT_ENDPOINT,
  REPORT_MAX_CHARS,
  REPORT_REPO,
  reportDetails,
  reportIssueUrl,
  sendReport,
  systemName,
  type Report,
} from "@daimon/core";

const report: Report = { kind: "falla", text: "La voz se corta al final", app: "escritorio", version: "0.1.1", system: "Linux" };
const answer = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });

describe("lo privado se tapa antes de mostrarse", () => {
  it.each([
    ["sk-or-v1-0123456789abcdef0123456789abcdef", "0123456789abcdef"],
    ["mi token es ghp_0123456789abcdef0123456789abcdef0123", "ghp_0123"],
    ["Authorization: Bearer abc123def456ghi789", "abc123def456"],
    ["OPENAI_API_KEY=clave1234567890", "clave1234567890"],
    ['{"password": "hunter2"}', "hunter2"],
    ["token=abcdefghijklmn", "abcdefghijklmn"],
    ["client_secret: 'unaclavelargasinnumeros'", "unaclavelarga"],
    ["-----BEGIN " + "PRIVATE KEY-----\nMIIabc\ndef\n-----END PRIVATE KEY-----", "MIIabc"],
    ["AKIA" + "ABCDEFGHIJKLMNOP", "ABCDEFGH"],
    ["hf_" + "abcdefghijklmnopqrst", "abcdefgh"],
    ["glpat-" + "abcdefghijklmnopqrst", "abcdefgh"],
    ["xoxb-" + "abcdefghijklmnopqrst", "abcdefgh"],
    ["AIza" + "SyAbcdefghijklmnopqrst", "SyAbcdef"],
    ["GOCSPX-" + "abcdefghijklmnopqrst", "abcdefgh"],
    ["ya29." + "abcdefghijklmnopqrst", "abcdefgh"],
    ["escribime a ana.perez@ejemplo.com", "ana.perez"],
    ["falla en /home/anaperez/proyectos/x.py", "anaperez"],
    ["falla en C:\\Users\\AnaPerez\\x.py", "AnaPerez"],
    ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123", "eyJzdWIi"],
  ])("%s", (text, secret) => {
    expect(hidePrivate(text)).not.toContain(secret);
  });

  it("un texto común queda igual", () => {
    const text = "Toqué el token de color y la clave del asunto es que no abre, el token: necesario. Tarda 10 segundos en /tmp/x";
    expect(hidePrivate(text)).toBe(text);
  });

  it("no se cuelga con un texto larguísimo", () => {
    const start = Date.now();
    hidePrivate("a".repeat(20_000) + "@" + "b.".repeat(10_000));
    expect(Date.now() - start).toBeLessThan(1000);
  });
});

describe("el reporte", () => {
  it("lleva el texto, la versión y el sistema, y nada más", () => {
    expect(Object.keys(prepareReport(report)).sort()).toEqual(["app", "kind", "system", "text", "version"]);
    expect(reportDetails(report)).toBe("Escritorio 0.1.1 · Linux");
  });

  it("se recorta y pide un mínimo de texto", () => {
    expect(prepareReport({ ...report, text: "x".repeat(9000) }).text).toHaveLength(REPORT_MAX_CHARS);
    expect(canSendReport("  corto   ")).toBe(false);
    expect(canSendReport(report.text)).toBe(true);
  });

  it("del sistema sale sólo el nombre", () => {
    expect(systemName("Mozilla/5.0 (Linux; Android 16; SM-S911B)")).toBe("Android");
    expect(systemName("Mozilla/5.0 (X11; Linux x86_64)")).toBe("Linux");
    expect(systemName("Mozilla/5.0 (Windows NT 10.0; Win64)")).toBe("Windows");
  });

  it("el issue prellenado va tapado y al repo público", () => {
    const url = new URL(reportIssueUrl({ ...report, text: "Falla con ana@correo.com\nsegunda línea" }));
    expect(url.pathname).toBe(`/${REPORT_REPO}/issues/new`);
    expect(url.searchParams.get("title")).toBe("Falla con [correo]");
    expect(url.searchParams.get("body")).toContain("Escritorio 0.1.1 · Linux");
    expect(url.href).not.toContain("ana%40");
  });

  it("si no entra entero en el enlace, lo dice", () => {
    const body = (text: string) => new URL(reportIssueUrl({ ...report, text })).searchParams.get("body");
    expect(body("a".repeat(3000))).toContain("No entró entero");
    expect(body("a".repeat(1500))).not.toContain("No entró entero");
  });
});

describe("mandarlo", () => {
  it("manda lo tapado y devuelve el enlace", async () => {
    const link = `https://github.com/${REPORT_REPO}/issues/7`;
    const fetcher = vi.fn(answer(200, { ok: true, url: link }));
    expect(await sendReport({ ...report, text: "Falla con ana@correo.com" }, fetcher)).toEqual({ ok: true, url: link });
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(REPORT_ENDPOINT);
    expect(JSON.parse(String(init.body)).text).toBe("Falla con [correo]");
  });

  it("un enlace a otro lado no se muestra", async () => {
    expect(await sendReport(report, answer(200, { ok: true, url: "https://malo.example/x" }))).toEqual({ ok: true, url: null });
  });

  it("dice el motivo si no salió, y no tira", async () => {
    expect(await sendReport(report, answer(429, { ok: false, error: "muchos" }))).toMatchObject({ ok: false, reason: expect.stringContaining("varios") });
    expect(await sendReport(report, answer(400, { ok: false, error: "formato" }))).toMatchObject({ ok: false, reason: expect.stringContaining("más corto") });
    expect(await sendReport(report, async () => new Response("<html>", { status: 200 }))).toMatchObject({ ok: false });
    expect(await sendReport(report, () => Promise.reject(new TypeError("red")))).toMatchObject({ ok: false, reason: expect.stringContaining("conexión") });
  });
});
