import { describe, expect, it } from "vitest";

import { MODULE_THEMES, moduleTheme } from "./moduleThemes";
import type { KernelModule } from "./types";

const withPath = (id: string, path: string, extra: Record<string, unknown> = {}): KernelModule => ({
  id,
  name: id,
  domain: id,
  role: "module",
  keywords: [],
  status: "missing",
  sizeBytes: 0,
  corpusTokens: 0,
  modelName: null,
  artifactName: null,
  extra: { origin: "public", path, ...extra },
});

// Los dominios que declaran hoy los manifiestos de `services/host-rs/spores/public`.
const REAL: Record<string, [string, string]> = {
  bun: ["tooling/node/bun", "web"],
  cloudflare_pages: ["tooling/deploy/cloudflare-pages", "ops"],
  daimon: ["apps/daimon", "models"],
  docker: ["tooling/docker", "ops"],
  drizzle: ["tooling/db/drizzle", "ops"],
  expo: ["tooling/mobile/expo", "web"],
  fastapi: ["web/python/fastapi", "python"],
  github: ["tooling/github/gh", "ops"],
  git_manual: ["code/git/manual", "ops"],
  huggingface: ["ml/huggingface", "models"],
  llamacpp: ["tooling/llm/llamacpp", "models"],
  nextjs: ["web/framework/nextjs", "web"],
  playwright: ["test/e2e/playwright", "web"],
  pnpm: ["tooling/node/pnpm", "web"],
  polars: ["data/python/polars", "python"],
  postgres: ["tooling/db/postgres", "ops"],
  pydantic: ["lang/python/pydantic", "python"],
  pytest: ["test/python/pytest", "python"],
  react: ["web/frontend/react", "web"],
  ruff: ["tooling/python/ruff", "python"],
  runpod: ["tooling/cloud/runpod", "ops"],
  skill_brainstorming: ["process/brainstorming", "process"],
  skill_debugging: ["process/debugging", "process"],
  skill_tdd: ["process/tdd", "process"],
  skill_verification: ["process/verification", "process"],
  ssh: ["tooling/ssh", "ops"],
  systemd: ["tooling/linux/systemd", "ops"],
  tailwind: ["web/css/tailwind", "web"],
  tauri: ["tooling/desktop/tauri", "web"],
  typescript: ["lang/typescript", "web"],
  uv: ["tooling/python/uv", "python"],
  vitest: ["test/js/vitest", "web"],
  webgen: ["web/generation", "web"],
  woodpecker: ["tooling/ci/woodpecker", "ops"],
  zod: ["lang/ts/zod", "web"],
};

// Los manifiestos de verdad, para que la tabla de arriba no se quede vieja sin que nadie lo note.
const MANIFESTS = import.meta.glob<string>("../../../../../services/host-rs/spores/public/*/spore.toml", {
  query: "?raw",
  import: "default",
  eager: true,
});
const declared = Object.entries(MANIFESTS).flatMap(([file, toml]) => {
  if (!/^mode = "knowledge"$/m.test(toml)) return [];
  const id = /^name = "([^"]+)"$/m.exec(toml)?.[1] ?? file;
  return [{ id, path: /^domain = "([^"]+)"$/m.exec(toml)?.[1] ?? "" }];
});

describe("moduleTheme contra los módulos que trae Daimon", () => {
  it("lee los manifiestos de verdad", () => {
    expect(declared.length).toBeGreaterThanOrEqual(30);
  });

  it("ninguno cae en «Otros»: todos tienen tema", () => {
    const sinTema = declared.filter((m) => moduleTheme(withPath(m.id, m.path)) === "other").map((m) => m.id);
    expect(sinTema).toEqual([]);
  });

  it("la tabla de esta prueba tiene los mismos módulos que hay, con el dominio que declara cada uno", () => {
    // Uno nuevo sin fila acá falla: hay que decir a qué tema va. Y una fila de uno que ya no está, también.
    expect(Object.keys(REAL).sort()).toEqual(declared.map((m) => m.id).sort());
    expect(Object.fromEntries(declared.map((m) => [m.id, m.path]))).toEqual(
      Object.fromEntries(Object.entries(REAL).map(([id, [path]]) => [id, path])),
    );
  });
});

describe("moduleTheme: el tema sale del dominio que declara el módulo", () => {
  it.each(Object.entries(REAL))("%s", (id, [path, theme]) => {
    expect(moduleTheme(withPath(id, path))).toBe(theme);
  });

  it("FastAPI es de Python aunque su dominio empiece por web", () => {
    expect(moduleTheme(withPath("fastapi", "web/python/fastapi"))).toBe("python");
  });

  it("el manual de un agente va con los agentes, diga lo que diga su dominio", () => {
    expect(moduleTheme(withPath("toolcalling_code", "web/x", { engine: "prompt" }))).toBe("agents");
  });

  it("uno creado desde el panel va al tema que se eligió, y sin tema a «Otros»", () => {
    expect(moduleTheme(withPath("mi-lib", "custom/web/mi-lib"))).toBe("web");
    expect(moduleTheme(withPath("mi-lib", "custom/python/mi-lib"))).toBe("python");
    expect(moduleTheme(withPath("mi-lib", "custom/mi-lib"))).toBe("other");
    // Un módulo que se llama como un tema no cae en ese tema por su nombre.
    expect(moduleTheme(withPath("web", "custom/web"))).toBe("other");
    // Ni un tema inventado, ni el de los agentes, que no se crean a mano.
    expect(moduleTheme(withPath("x", "custom/inventado/x"))).toBe("other");
    expect(moduleTheme(withPath("x", "custom/agents/x"))).toBe("other");
  });

  it("sin dominio (sólo corpus) usa lo que se sabe de él, y si no «Otros»", () => {
    expect(moduleTheme(withPath("git", ""))).toBe("ops");
    expect(moduleTheme(withPath("desconocido", ""))).toBe("other");
    expect(moduleTheme({ ...withPath("viejo", ""), extra: undefined })).toBe("other");
  });

  it("un dominio que no se reconoce va a «Otros», no desaparece", () => {
    expect(moduleTheme(withPath("raro", "cocina/recetas"))).toBe("other");
  });

  it("cada tema tiene nombre y explicación, y sólo el de los agentes no se puede crear", () => {
    expect(MODULE_THEMES.filter((theme) => !theme.creatable).map((theme) => theme.id)).toEqual(["agents"]);
    expect(MODULE_THEMES.every((theme) => theme.label && theme.what)).toBe(true);
    expect(new Set(MODULE_THEMES.map((theme) => theme.id)).size).toBe(MODULE_THEMES.length);
  });
});
