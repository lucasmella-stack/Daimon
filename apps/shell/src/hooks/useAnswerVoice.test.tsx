// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { useAnswerVoice } from "./useAnswerVoice";

it("cada oración de una respuesta privada viaja marcada como privada, y antes corta lo que sonaba", () => {
  const enqueueSpeak = vi.fn(async () => {});
  const cancelSpeech = vi.fn();
  const { result } = renderHook(() => useAnswerVoice({ enqueueSpeak, cancelSpeech, state: "idle" }));

  result.current.speak("Criás alpacas en Tandil. Son siete en total.", { private: true });

  expect(cancelSpeech).toHaveBeenCalledTimes(1);
  expect(enqueueSpeak.mock.calls).toEqual([
    ["Criás alpacas en Tandil.", { private: true }],
    ["Son siete en total.", { private: true }],
  ]);
});
