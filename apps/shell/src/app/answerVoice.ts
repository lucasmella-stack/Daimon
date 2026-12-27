import { createContext } from "react";

import type { SpeakRequest } from "../hooks/useVoice";

/**
 * La voz de Daimon al alcance de cualquier respuesta escrita (el chat, el Editor): «Leer en voz
 * alta». La provee `App`, que es quien tiene la voz; sin proveedor el botón no se ofrece.
 */
export interface AnswerVoice {
  /** Corta lo que se esté diciendo y dice el texto (sin código ni etiquetas), respetando si es privado. */
  speak: (text: string, request: SpeakRequest) => void;
  stop: () => void;
  /** La voz está preparando o diciendo algo. */
  busy: boolean;
}

export const AnswerVoiceContext = createContext<AnswerVoice | null>(null);
