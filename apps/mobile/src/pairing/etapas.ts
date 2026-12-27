export type Stage = "loading" | "opening" | "paired" | "unpaired";

/**
 * La pantalla con que arranca el teléfono. Si al emparejar el tema de la PC obligó a recargar la
 * app, la apertura quedó anotada y se ve ahora, ya con los colores buenos (13/12: la recarga la
 * cortaba a la mitad).
 */
export function etapaAlArrancar({ emparejado, aperturaPendiente }: { emparejado: boolean; aperturaPendiente: boolean }): Stage {
  if (!emparejado) return "unpaired";
  return aperturaPendiente ? "opening" : "paired";
}
