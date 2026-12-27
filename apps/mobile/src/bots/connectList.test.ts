import { describe, expect, it } from "vitest";
import type { ConnectService } from "@daimon/core";

import { connectLists, isServerAddress, newMailAccount, serviceOutcome } from "./connectList";

const service = (id: string, over: Partial<ConnectService> = {}): ConnectService => ({
  id,
  label: id,
  what: "",
  connected: false,
  waiting: false,
  error: null,
  ...over,
});

describe("la lista de Conectar", () => {
  const servers = [service("notion", { label: "Notion", what: "Páginas" }), service("github", { label: "GitHub", connected: true })];

  it("separa lo conectado de lo que se puede conectar, y muestra lo que el bot perdió", () => {
    const lists = connectLists(servers, ["github", "notion", "srv-viejo"], "");
    expect(lists.connected.map((s) => s.id)).toEqual(["github"]);
    expect(lists.available.map((s) => s.id)).toEqual(["notion"]);
    expect(lists.lost).toEqual(["notion", "srv-viejo"]);
  });

  it("busca por nombre o por lo que hace, sin importar tildes; lo perdido no depende de la búsqueda", () => {
    expect(connectLists(servers, [], "paginas").available.map((s) => s.id)).toEqual(["notion"]);
    expect(connectLists(servers, ["github"], "notion")).toMatchObject({ connected: [], lost: [] });
  });
});

describe("cuándo terminó una conexión", () => {
  it("espera mientras el host espera; conectado es listo; soltado sin conectar es un error", () => {
    expect(serviceOutcome("a", [service("a", { waiting: true })])).toBeNull();
    expect(serviceOutcome("a", [service("a", { connected: true })])).toEqual({ ok: true, error: null });
    expect(serviceOutcome("a", [service("a", { error: "Lo cancelaste." })])).toEqual({ ok: false, error: "Lo cancelaste." });
    expect(serviceOutcome("a", [])?.ok).toBe(false);
  });

  it("un correo nuevo es el que no estaba y ya sirve", () => {
    const account = (email: string, status: "ok" | "reconnect" = "ok") => ({ email, status, connected_at: "" });
    expect(newMailAccount(["a@x.com"], [account("a@x.com")])).toBeNull();
    expect(newMailAccount(["a@x.com"], [account("a@x.com"), account("b@x.com", "reconnect")])).toBeNull();
    expect(newMailAccount(["a@x.com"], [account("a@x.com"), account("b@x.com")])).toBe("b@x.com");
  });

  it("una dirección de servidor va con https", () => {
    expect(isServerAddress(" https://mcp.example.com/mcp ")).toBe(true);
    for (const bad of ["http://mcp.example.com", "https://", "notion", "https://con espacio.com"]) expect(isServerAddress(bad)).toBe(false);
  });
});
