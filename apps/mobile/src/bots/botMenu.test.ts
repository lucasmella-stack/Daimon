import { describe, expect, it } from "vitest";

import { botMenuKeys } from "./botMenu";

describe("las opciones de un bot en el teléfono", () => {
  it("un bot activo se edita, se archiva o se elimina", () => {
    expect(botMenuKeys({ archived: false, canEdit: true, confirming: false })).toEqual(["edit", "archive", "delete"]);
  });

  it("uno archivado no se edita: se restaura o se elimina", () => {
    expect(botMenuKeys({ archived: true, canEdit: true, confirming: false })).toEqual(["restore", "delete"]);
  });

  it("desde la lista no hay ficha que abrir: no se ofrece editar", () => {
    expect(botMenuKeys({ archived: false, canEdit: false, confirming: false })).toEqual(["archive", "delete"]);
  });

  it("eliminar no tiene vuelta atrás: se pregunta, y ahí sólo se confirma o se cancela", () => {
    expect(botMenuKeys({ archived: false, canEdit: true, confirming: true })).toEqual(["confirm-delete", "cancel"]);
  });
});
