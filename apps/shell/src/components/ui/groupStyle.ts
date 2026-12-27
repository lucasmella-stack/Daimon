import { createContext } from "react";

/**
 * Cómo se dibuja un `Group`: `card` (tarjeta con borde, para una página suelta)
 * o `flat` (sólo divisorias). Un contenedor no va dentro de otro: el panel de
 * Ajustes ya es uno, así que adentro pide `flat`.
 */
export const GroupStyleContext = createContext<"card" | "flat">("card");
