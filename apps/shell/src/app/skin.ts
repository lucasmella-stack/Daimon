/**
 * El skin de la interfaz según el tema: Auro (claro u oscuro) o el de daimon. La
 * mascota ya no cambia con el skin —lleva los ojos del personaje en cualquier tema—;
 * lo usa Ajustes para saber si el color de la interfaz lo pone la marca.
 */

export type CrtSkin = 'daimon' | 'auro';

export function skinForTheme(theme: string | null | undefined): CrtSkin {
  return theme === 'auro' || theme === 'auro-dark' ? 'auro' : 'daimon';
}
