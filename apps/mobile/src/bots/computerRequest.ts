import type { ComputerStatus } from "./botComputer";

/**
 * Qué ofrece el cartel: tomarla (`take`), devolverla (`yours`) o, ya devuelta desde acá, avisarle al
 * bot que siga (`returned`). `off`: apagada o sin leer todavía, no hay qué tomar.
 */
export type RequestStage = "off" | "take" | "yours" | "returned";

export function requestStage(status: ComputerStatus | null, taken: boolean): RequestStage {
  if (status?.state !== "encendida") return "off";
  if (status.control === "persona") return "yours";
  return taken ? "returned" : "take";
}
