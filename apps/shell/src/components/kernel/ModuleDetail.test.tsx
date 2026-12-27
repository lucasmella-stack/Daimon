// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { KernelModule } from "../../app/kernel/types";
import { ModuleDetail } from "./ModuleDetail";

function moduleWith(keywords: string[]): KernelModule {
  return {
    id: "uv",
    name: "uv",
    domain: "uv",
    role: "module",
    keywords,
    status: "missing",
    enabled: true,
    sizeBytes: 0,
    corpusTokens: 1200,
    modelName: null,
    artifactName: null,
  };
}

afterEach(cleanup);

describe("ModuleDetail sin estados KV (5/11)", () => {
  it("un módulo con palabras clave dice que el chat lo elige solo", () => {
    render(<ModuleDetail module={moduleWith(["uv", "venv"])} onToggle={() => {}} onClose={() => {}} />);
    expect(screen.getByText(/el chat lo elige solo por sus palabras clave/)).toBeTruthy();
  });

  it("uno sin palabras clave no promete que el chat lo elija", () => {
    // `missing` también sale para un corpus sin spore.toml: sin palabras clave el router no lo ve.
    render(<ModuleDetail module={moduleWith([])} onToggle={() => {}} onClose={() => {}} />);
    expect(screen.queryByText(/el chat lo elige solo/)).toBeNull();
    expect(screen.getByText(/Sin palabras clave todavía/)).toBeTruthy();
  });
});
