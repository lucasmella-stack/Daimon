/** Si un arrastre soltado cierra la pantalla: pasó un cuarto del ancho, o iba rápido hacia la izquierda. */
export function shouldClose(dx: number, vx: number, width: number): boolean {
  return dx < -width * 0.25 || (dx < -24 && vx < -0.5);
}
