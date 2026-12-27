import { describe, expect, it } from "vitest";
import { folderName, formatBytes, sessionsByRepo } from "@daimon/core";

describe("el nombre de una carpeta (escritorio y teléfono)", () => {
  it("es el último tramo, con barra final o barras de Windows", () => {
    expect(folderName("/home/ana/Documentos/tienda")).toBe("tienda");
    expect(folderName("/home/ana/tienda/")).toBe("tienda");
    expect(folderName("C:\\proyectos\\tienda")).toBe("tienda");
  });

  it("sin tramos devuelve lo que llegó", () => {
    expect(folderName("/")).toBe("/");
  });

  it("los repos del panel se nombran igual", () => {
    const [repo] = sessionsByRepo([
      { id: "s1", title: "x", metadata: { workflow: "coding-team-v1", source_workspace: "/home/ana/tienda/" } },
    ] as never);
    expect(repo!.name).toBe("tienda");
  });
});

describe("un tamaño para leer", () => {
  it("bytes enteros, KB y MB con un decimal y coma", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(12_595)).toBe("12,3 KB");
    expect(formatBytes(1_572_864)).toBe("1,5 MB");
    // Un audio o un documento grande no se ve como «1536,0 MB».
    expect(formatBytes(1.5 * 1024 ** 3)).toBe("1,5 GB");
  });

  it("el borde: 1023 B todavía son bytes y 1024 ya es 1,0 KB", () => {
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1,0 KB");
  });
});
