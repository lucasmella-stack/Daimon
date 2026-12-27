import { describe, expect, it } from "vitest";

import {
  enabledSurfaces,
  guardView,
  isSurfaceEnabled,
  pickInitialView,
  PRODUCT_PROFILE,
  resolveProductProfile,
} from "./productProfile";
import type { ShellView } from "../components/ShellSidebar";

const ALL_VIEWS: ShellView[] = [
  "chat",
  "bots",
  "projects",
  "memory",
  "editor",
  "radar",
  "house",
  "harband",
  "servers",
  "settings",
  "kernel",
  "router",
  "automations",
  "customize",
];

describe("resolveProductProfile", () => {
  it("defaults to workbench when the env value is absent or empty", () => {
    expect(resolveProductProfile(undefined)).toBe("workbench");
    expect(resolveProductProfile(null)).toBe("workbench");
    expect(resolveProductProfile("")).toBe("workbench");
  });

  it("resolves full case-insensitively and ignores surrounding whitespace", () => {
    expect(resolveProductProfile("full")).toBe("full");
    expect(resolveProductProfile("FULL")).toBe("full");
    expect(resolveProductProfile("Full")).toBe("full");
    expect(resolveProductProfile(" full ")).toBe("full");
  });

  it("falls back to workbench on unknown values", () => {
    expect(resolveProductProfile("kitchen")).toBe("workbench");
  });

  it("the test bundle runs on the launch default", () => {
    expect(PRODUCT_PROFILE).toBe("workbench");
  });
});

describe("enabledSurfaces", () => {
  it("workbench exposes only the top-level launch surfaces", () => {
    expect([...enabledSurfaces("workbench")].sort()).toEqual(
      // `customize` entra desde el menú del Cerebro, no como pestaña de arriba:
      // fuera del perfil su entrada no se dibujaba y la pantalla era inalcanzable.
      // `bots` se abre desde la barra del chat (el botón Bots y la lista de bots).
      ["bots", "chat", "customize", "editor", "kernel", "memory", "projects", "servers", "settings"].sort(),
    );
  });

  it("full keeps every existing surface", () => {
    expect([...enabledSurfaces("full")].sort()).toEqual([...ALL_VIEWS].sort());
  });

  it("hides the experimental panels in workbench", () => {
    const hidden: ShellView[] = [
      "radar",
      "house",
      "harband",
      "router",
      "automations",
    ];
    for (const view of hidden) expect(isSurfaceEnabled(view, "workbench")).toBe(false);
  });

  it("keeps internal capabilities reachable: chat/editor stay enabled in workbench", () => {
    expect(isSurfaceEnabled("chat", "workbench")).toBe(true);
    expect(isSurfaceEnabled("editor", "workbench")).toBe(true);
    expect(isSurfaceEnabled("memory", "workbench")).toBe(true);
  });

  it("Servidores (D-Control) se ve también en el lanzamiento", () => {
    expect(isSurfaceEnabled("servers", "workbench")).toBe(true);
    expect(isSurfaceEnabled("servers", "full")).toBe(true);
  });

  it("Proyectos se ve también en el lanzamiento: el RAG de Nacho ya está instalado (30/10)", () => {
    expect(isSurfaceEnabled("projects", "workbench")).toBe(true);
    expect(isSurfaceEnabled("projects", "full")).toBe(true);
  });
});

describe("guardView", () => {
  it("passes through enabled views", () => {
    expect(guardView("editor", "workbench")).toBe("editor");
    expect(guardView("radar", "full")).toBe("radar");
  });

  it("collapses disabled views to chat", () => {
    expect(guardView("radar", "workbench")).toBe("chat");
    expect(guardView("automations", "workbench")).toBe("chat");
  });

  it("never rejects a view in full", () => {
    for (const view of ALL_VIEWS) expect(guardView(view, "full")).toBe(view);
  });
});

describe("pickInitialView", () => {
  it("takes the first candidate the profile enables", () => {
    expect(pickInitialView(["radar", "editor"], "workbench")).toBe("editor");
    expect(pickInitialView(["radar", "editor"], "full")).toBe("radar");
  });

  it("ignores null/unknown candidates", () => {
    expect(pickInitialView([null, undefined, "nope", "home", "editor"], "workbench")).toBe("editor");
  });

  it("falls back to chat when nothing survives", () => {
    expect(pickInitialView(["harband", "router"], "workbench")).toBe("chat");
    expect(pickInitialView([], "workbench")).toBe("chat");
  });
});
