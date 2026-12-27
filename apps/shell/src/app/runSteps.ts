import type { RunStep } from "@daimon/core";

/**
 * El comando y su salida como texto para la Terminal: lo que se vería de haberlo corrido ahí. La
 * terminal quiere `\r\n`, y la salida de un comando ajeno no le manda secuencias de control.
 */
export function terminalText(step: RunStep): string {
  const text = `$ ${step.detail ?? ""}\n${step.output ?? ""}`.trimEnd();
  // También los C1 (0x80–0x9f): xterm toma 0x9b y 0x9d como CSI y OSC aunque no haya ESC adelante.
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "").replace(/\n/g, "\r\n");
}
