/**
 * Daimon-O («origin»): el modelo local de Daimon, cuatro modelos que trabajan juntos. El host
 * sirve tres con el alias `daimon-charla` (el núcleo: conversación, texto de capturas e imágenes)
 * y Mellum 2.1 programa. Para la persona es uno solo y se llama así en toda la app (escritorio y
 * teléfono, también en la tarjeta del Motor) y en la web; el alias queda para el cable. El host lo
 * nombra igual (`DAIMON_O_NAME` en services/host/daimon_host/backends/local_parts.py).
 */
export const DAIMON_O = { alias: "daimon-charla", name: "Daimon-O", coder: "mellum2.1" } as const;

/** El nombre legible de cada modelo que puede servir llama-server, por su alias (`--alias`). */
const LOCAL_MODEL_NAMES: Record<string, string> = {
  "qwen3-vl-30b": "Qwen3-VL 30B",
  "gemma4-e4b": "Gemma 4 E4B",
  "mellum2.1": "Mellum 2.1",
  [DAIMON_O.alias]: DAIMON_O.name,
};

/**
 * El nombre con que se le muestra a la persona un modelo local, dado el alias que sirve el host.
 * Uno que no está en la tabla se muestra por su alias: mejor un nombre feo que uno equivocado.
 */
export function localModelName(alias: string): string {
  return LOCAL_MODEL_NAMES[alias] ?? alias;
}
