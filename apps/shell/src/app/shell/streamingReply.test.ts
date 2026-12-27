import { describe, expect, it } from "vitest";

import { visibleStreamingReply } from "./streamingReply";

const REPLY = "voy escribiendo...";

describe("visibleStreamingReply", () => {
  it("en modo voz se muestra siempre, aunque el audio no se haya liberado", () => {
    expect(
      visibleStreamingReply({ streamingReply: REPLY, voiceMode: true, liveReplyReleased: false }),
    ).toBe(REPLY);
  });

  it("fuera del modo voz espera a que la orquestación libere la respuesta", () => {
    expect(
      visibleStreamingReply({ streamingReply: REPLY, voiceMode: false, liveReplyReleased: false }),
    ).toBe("");
    expect(
      visibleStreamingReply({ streamingReply: REPLY, voiceMode: false, liveReplyReleased: true }),
    ).toBe(REPLY);
  });

  it("sin texto en curso no inventa nada", () => {
    expect(
      visibleStreamingReply({ streamingReply: "", voiceMode: true, liveReplyReleased: true }),
    ).toBe("");
  });
});
