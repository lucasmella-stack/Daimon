/**
 * El pliegue de la barra, calcado del *Sidebar collapse* de bencho.dev
 * (Sebastiano Guerriero): la barra se achica hasta un riel de íconos y las
 * etiquetas NO se reacomodan, se recortan y se apagan en el lugar. Por eso
 * cada ícono vive en la misma columna en los dos estados (centro a 28 px, la
 * mitad del riel de 56) y nada salta: sólo cambia el ancho.
 *
 * Al plegar, el texto se apaga rápido (100 ms) para no verse cortado; al
 * desplegar entra un poco después (75 ms) para acompañar al ancho.
 */
export const RAIL_WIDTH_TRANSITION =
  'transition-[width] duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none';

export function foldClass(collapsed: boolean): string {
  return `transition-opacity motion-reduce:transition-none ${
    collapsed ? 'pointer-events-none opacity-0 duration-100' : 'opacity-100 duration-200 delay-75'
  }`;
}
