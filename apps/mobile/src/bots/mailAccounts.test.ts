import { describe, expect, it } from "vitest";

import type { Bot } from "@daimon/core";
import { alternarCuenta, cuentasDelBot } from "./mailAccounts";

const bot = (over: Partial<Bot>) => ({ mail_account: "", ...over }) as Bot;

describe("las cuentas de correo de un bot en el teléfono", () => {
  it("lee todas las cuentas, y con un host viejo la única que manda", () => {
    expect(cuentasDelBot(bot({ mail_account: "a@x.com", mail_accounts: ["a@x.com", "b@y.com"] }))).toEqual(["a@x.com", "b@y.com"]);
    expect(cuentasDelBot(bot({ mail_account: "a@x.com" }))).toEqual(["a@x.com"]);
    expect(cuentasDelBot(bot({}))).toEqual([]);
  });

  it("tildar suma al final, destildar saca y Sin correo las saca todas", () => {
    expect(alternarCuenta(["a@x.com"], "b@y.com")).toEqual(["a@x.com", "b@y.com"]);
    expect(alternarCuenta(["a@x.com", "b@y.com"], "a@x.com")).toEqual(["b@y.com"]);
    expect(alternarCuenta(["a@x.com", "b@y.com"], "")).toEqual([]);
  });
});
