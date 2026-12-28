// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { AgentAttachment } from "../app/agentCommands";
import { useAgentPhotos } from "./useAgentPhotos";

const png = (name = "captura.png") => new File([new Uint8Array([65, 66, 67])], name, { type: "image/png" });

function setup() {
  let n = 0;
  const upload = vi.fn(async (file: File): Promise<AgentAttachment> => ({
    id: `att-${++n}`,
    name: file.name,
    content_type: file.type,
    kind: "image",
    size: file.size,
    checksum: "x",
  }));
  const hook = renderHook(() => useAgentPhotos(upload));
  return { ...hook, upload };
}

/** Un envío que no salió: las fotos se suben y vuelven al cuadro, listas para reintentar. */
async function send(photos: ReturnType<typeof useAgentPhotos>): Promise<string[]> {
  const taken = photos.take();
  const ids = await photos.uploadAll(taken);
  photos.giveBack(taken);
  return ids;
}

describe("useAgentPhotos: las fotos de Código esperan en el input", () => {
  it("una imagen queda como miniatura y no se sube hasta mandar", async () => {
    const { result, upload } = setup();
    await act(async () => {
      await result.current.add(png());
    });
    expect(result.current.photos).toHaveLength(1);
    expect(result.current.photos[0]!.src).toBe("data:image/png;base64,QUJD");
    expect(upload).not.toHaveBeenCalled();
  });

  it("al mandar se sube cada una, una sola vez aunque se reintente", async () => {
    const { result, upload } = setup();
    await act(async () => {
      await result.current.add(png());
    });
    let ids: string[] = [];
    await act(async () => {
      ids = await send(result.current);
    });
    expect(ids).toEqual(["att-1"]);
    const sent = upload.mock.calls[0]![0];
    expect([sent.name, sent.type, sent.size]).toEqual(["captura.png", "image/png", 3]);
    await act(async () => {
      ids = await send(result.current);
    });
    expect(ids).toEqual(["att-1"]);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("marcada después de subirla, se vuelve a subir la marcada", async () => {
    const { result, upload } = setup();
    await act(async () => {
      await result.current.add(png());
      await send(result.current);
    });
    act(() => result.current.replace(result.current.photos[0]!.id, { base64: "TUFSQ0FEQQ", mime: "image/jpeg" }));
    let ids: string[] = [];
    await act(async () => {
      ids = await send(result.current);
    });
    expect(ids).toEqual(["att-2"]);
    expect(upload.mock.calls[1]![0].type).toBe("image/jpeg");
    expect(upload.mock.calls[1]![0].name).toBe("captura.jpg");
  });

  it("si una no sube, dice cuál y las fotos quedan", async () => {
    const { result, upload } = setup();
    upload.mockRejectedValueOnce(new Error("HTTP 413"));
    await act(async () => {
      await result.current.add(png("grande.png"));
    });
    await act(async () => {
      const taken = result.current.take();
      await expect(result.current.uploadAll(taken)).rejects.toThrow("No se pudo adjuntar grande.png: Daimon contestó con un error (413)");
      result.current.giveBack(taken);
    });
    expect(result.current.photos).toHaveLength(1);
  });

  it("un archivo que no es imagen no entra, y quitar o vaciar las saca", async () => {
    const { result } = setup();
    let added = true;
    await act(async () => {
      added = await result.current.add(new File(["hola"], "nota.txt", { type: "text/plain" }));
      await result.current.add(png("a.png"));
      await result.current.add(png("b.png"));
    });
    expect(added).toBe(false);
    act(() => result.current.remove(result.current.photos[0]!.id));
    expect(result.current.photos.map((p) => p.name)).toEqual(["b.png"]);
    act(() => void result.current.take());
    expect(result.current.photos).toEqual([]);
  });
});
