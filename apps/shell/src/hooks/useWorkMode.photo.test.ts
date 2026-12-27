import { describe, expect, it } from "vitest";

import { photoFile } from "./useWorkMode";

describe("photoFile", () => {
  it("arma el archivo de la foto con sus bytes y su tipo, para subirla como adjunto", async () => {
    const file = photoFile({ base64: "QUJD", mime: "image/jpeg" });
    expect(file.type).toBe("image/jpeg");
    expect(file.name).toBe("foto.jpg");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([65, 66, 67]));
  });
});
