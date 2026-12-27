import type { ReactNode } from 'react';

import { useMediaQuery } from '../../hooks/useMediaQuery';

/** El mismo corte que `md:` de Tailwind. */
export const DESKTOP_QUERY = '(min-width: 768px)';

/**
 * Monta a sus hijos sólo en escritorio. Ocultarlos con `hidden md:block` no
 * alcanza: siguen montados, y la barra de escritorio ofrece su hueco al
 * editor. En el celular, al cerrar el cajón, el Control de código se mudaba a
 * esa barra invisible y corría git sin que nadie lo viera.
 */
export function DesktopOnly({ children }: { children: ReactNode }) {
  return useMediaQuery(DESKTOP_QUERY) ? <>{children}</> : null;
}
