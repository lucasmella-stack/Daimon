import { describe, expect, it } from "vitest";

import { asksToConnectProvider } from "./providerConnect";

describe("asksToConnectProvider", () => {
  it.each([
    "conecta la api de aimlapi porfa",
    "Conectate a Groq con /home/ana/clave.txt",
    "conectá la clave de together",
    "conectar el proveedor mistral",
  ])("«%s» es conectar una API", (text) => expect(asksToConnectProvider(text)).toBe(true));

  it.each([
    "conectá el bluetooth",
    "¿cómo se conecta el login con la base?",
    "ordená las fotos de descargas",
    "la api del login tira 500, arreglala",
  ])("«%s» no lo es", (text) => expect(asksToConnectProvider(text)).toBe(false));
});
