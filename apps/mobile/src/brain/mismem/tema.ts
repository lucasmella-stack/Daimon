/**
 * La dirección de misMEM con el tema de la app: la puerta lo pasa a la interfaz (`?theme=`), que
 * se pinta igual que Daimon. Antes iba fijo en oscuro y con un tema claro misMEM quedaba negro.
 */
export function direccionDeMismem(host: string, path: string, claro: boolean): string {
  return `${host}${path}&theme=${claro ? "light" : "dark"}`;
}
