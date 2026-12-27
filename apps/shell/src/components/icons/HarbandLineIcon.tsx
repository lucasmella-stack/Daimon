/**
 * El ícono oficial del hårband (`public/harband-icono.webp`, 370×256) como ícono
 * de línea monocromo: una máscara pintada con `currentColor` (`.harband-line-icon`
 * en index.css), así toma el color del texto en los dos temas.
 *
 * Es el mismo dibujo que `HarbandIcon`; ése pinta la máscara con el blanco o el
 * degradé de la barra y del panel del hårband.
 *
 * Mide 16px de alto como los demás íconos y conserva su proporción.
 */
export function HarbandLineIcon({ className = '' }: { className?: string }) {
  return <span aria-hidden="true" className={`harband-line-icon h-4 aspect-[370/256] shrink-0 ${className}`} />;
}
