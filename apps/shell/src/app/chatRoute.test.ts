import { describe, expect, it } from "vitest";

import { chatRouteOptions } from "./chatRoute";

const values = (local: boolean, cloud: boolean, current: Parameters<typeof chatRouteOptions>[2]) =>
  chatRouteOptions(local, cloud, current).map((option) => option.value);

describe("chatRouteOptions: quién puede contestar el chat ahora", () => {
  it("con local y nube se puede elegir cualquiera de los tres", () => {
    expect(values(true, true, "ask")).toEqual(["local_only", "ask", "cloud_always"]);
  });

  it("sin nube sólo queda el local; sin local, sólo la nube", () => {
    expect(values(true, false, "local_only")).toEqual(["local_only"]);
    expect(values(false, true, "cloud_always")).toEqual(["cloud_always"]);
  });

  // "Preguntar si falla" arranca en local y escala a la nube: necesita los dos.
  it("preguntar si falla necesita las dos cosas", () => {
    expect(values(true, false, null)).not.toContain("ask");
    expect(values(false, true, null)).not.toContain("ask");
  });

  // Lo que el host tiene guardado se muestra aunque hoy no se pueda cumplir.
  it("el modo vigente se ofrece aunque ya no esté disponible", () => {
    expect(values(true, false, "cloud_always")).toEqual(["local_only", "cloud_always"]);
    expect(values(false, false, "ask")).toEqual(["ask"]);
    expect(values(false, false, null)).toEqual([]);
  });
});
