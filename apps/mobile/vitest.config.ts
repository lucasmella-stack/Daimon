import { defineConfig } from "vitest/config";

// Sólo la lógica pura de `src/` (node, sin React Native). La guarda de Metro y el plugin de firma
// usan `node --test` (`test:metro`, `test:plugins`); `pnpm test` corre las tres.
export default defineConfig({
  test: { include: ["src/**/*.test.ts"], environment: "node" },
});
