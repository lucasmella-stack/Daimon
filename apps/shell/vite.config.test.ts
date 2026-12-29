import { afterEach, expect, it, vi } from "vitest";

import config from "./vite.config";

afterEach(() => vi.unstubAllEnvs());

function listensOn(): (string | boolean | undefined)[] {
  const { server, preview } = config({ command: "serve", mode: "development" });
  return [server?.host, preview?.host];
}

/** El motor atiende sin clave a lo que llega de esta máquina, y todo lo que Vite reenvía llega de esta máquina. */
it("sólo escucha en esta máquina: abierta a la red, un vecino corría comandos sin clave", () => {
  vi.stubEnv("DAIMON_SHELL_HOST", "");
  expect(listensOn()).toEqual(["127.0.0.1", "127.0.0.1"]);
});

it("quien la pone detrás de un proxy elige dónde escucha", () => {
  vi.stubEnv("DAIMON_SHELL_HOST", "172.17.0.1");
  expect(listensOn()).toEqual(["172.17.0.1", "172.17.0.1"]);
});
