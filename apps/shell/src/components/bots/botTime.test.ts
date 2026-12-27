import { describe, expect, it } from "vitest";

import { botMessageTime, botTimeAgo } from "./botTime";

const NOW = Date.parse("2026-10-12T20:00:00+00:00");

describe("botTimeAgo", () => {
  it.each([
    ["2026-10-12T19:59:40+00:00", "ahora"],
    ["2026-10-12T19:55:00+00:00", "5m"],
    ["2026-10-12T17:00:00+00:00", "3h"],
    ["2026-10-10T20:00:00+00:00", "2d"],
  ])("%s → %s", (iso, expected) => {
    expect(botTimeAgo(iso, NOW)).toBe(expected);
  });

  it("pasada la semana muestra la fecha", () => {
    expect(botTimeAgo("2026-09-01T12:00:00+00:00", NOW)).toMatch(/1/);
  });

  it("sin fecha, o con una ilegible, no dice nada", () => {
    expect(botTimeAgo("", NOW)).toBe("");
    expect(botTimeAgo("ayer", NOW)).toBe("");
  });
});

describe("botMessageTime", () => {
  // Fechas armadas en la hora local: la prueba da lo mismo en cualquier zona.
  const local = (day: number, hour: number, minute: number) => new Date(2026, 9, day, hour, minute).toISOString();
  const now = new Date(2026, 9, 15, 21, 30).getTime(); // jueves 15/10, 21:30

  it.each([
    [local(15, 14, 5), "14:05"],
    [local(15, 0, 0), "00:00"],
    [local(14, 23, 59), "ayer 23:59"],
    [local(12, 9, 7), "lun 09:07"],
    [local(8, 18, 0), "8 oct 18:00"],
  ])("%s → %s", (iso, expected) => {
    expect(botMessageTime(iso, now)).toBe(expected);
  });

  it("sin fecha no dice nada", () => {
    expect(botMessageTime("", now)).toBe("");
    expect(botMessageTime("cualquier cosa", now)).toBe("");
  });
});
