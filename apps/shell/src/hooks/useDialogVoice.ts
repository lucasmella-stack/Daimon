import { useCallback, useState } from "react";

/**
 * Los ojos del monitor mientras el globo escribe: `speaking` desde la primera
 * letra hasta que termina (así la cara no cambia de expresión en cada espacio)
 * y la amplitud de cada letra para que se estiren como si hablara.
 */
export function useDialogVoice(): {
  speaking: boolean;
  amplitude: number;
  onSpeak: (amplitude: number | null) => void;
} {
  const [voice, setVoice] = useState<number | null>(null);
  const onSpeak = useCallback((amplitude: number | null) => setVoice(amplitude), []);
  return { speaking: voice !== null, amplitude: voice ?? 0, onSpeak };
}
