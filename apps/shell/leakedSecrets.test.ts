import { expect, it } from "vitest";

import { leakedSecrets } from "./leakedSecrets";

it("nombra la variable cuyo valor quedó en el código, sin decir el valor", () => {
  const env = { VITE_ELEVENLABS_API_KEY: "clave-larga-123", OTRA_TOKEN: "no-aparece-99", VITE_HOST_URL: "http://x-host" };
  expect(leakedSecrets(env, 'const k="clave-larga-123",h="http://x-host"')).toEqual(["VITE_ELEVENLABS_API_KEY"]);
  expect(leakedSecrets({ MI_KEY: "1" }, "a=1")).toEqual([]);
});
