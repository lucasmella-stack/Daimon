/**
 * El nombre al lado del ícono, que aparece sólo cuando la barra se estira.
 * Es una container query sobre la barra (`@container/sidebar` en el aside),
 * no sobre la ventana: lo que importa es cuánto mide la barra. Plegada no se
 * dibuja, porque en 56 px sólo entra el ícono.
 */
export function StretchLabel({ text, collapsed }: { text: string; collapsed: boolean }) {
  if (collapsed) return null;
  return <span className="hidden truncate @min-[22rem]/sidebar:inline">{text}</span>;
}
