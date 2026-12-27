/** Si la persona pidió menos movimiento: sin giro, sin parpadeo, sin ronda de expresiones. */
export const prefersReducedMotion = (): boolean =>
  typeof window !== "undefined" &&
  (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
