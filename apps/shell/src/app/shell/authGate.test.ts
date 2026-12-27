import { describe, expect, it } from "vitest";

import { authGateScreen } from "./authGate";

describe("authGateScreen", () => {
  it("mientras verifica la sesión no muestra el login", () => {
    expect(authGateScreen({ checking: true, loginRequired: true, hasSession: false })).toBe(
      "checking",
    );
    expect(authGateScreen({ checking: true, loginRequired: false, hasSession: true })).toBe(
      "checking",
    );
  });

  it("pide login sólo si el server lo exige y no hay sesión", () => {
    expect(authGateScreen({ checking: false, loginRequired: true, hasSession: false })).toBe(
      "login",
    );
    expect(authGateScreen({ checking: false, loginRequired: true, hasSession: true })).toBeNull();
  });

  it("en modo local (sin login obligatorio) entra sin sesión", () => {
    expect(authGateScreen({ checking: false, loginRequired: false, hasSession: false })).toBeNull();
  });
});
