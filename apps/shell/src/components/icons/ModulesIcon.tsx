/**
 * El ícono de Módulos: una partícula con otras más chicas girando alrededor. Es un dibujo propio,
 * con el trazo de los de Tabler que usa el resto de la barra: cada módulo es un pedazo de conocimiento que se le suma al núcleo.
 */
export function ModulesIcon({ size = 18, stroke = 1.75 }: { size?: number; stroke?: number }) {
  return (
    <svg
      data-modules-icon=""
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {/* el núcleo */}
      <circle cx="12" cy="12" r="2.75" />
      {/* la órbita, abierta donde va cada partícula */}
      <path d="M9.4 4A8.4 8.4 0 0 1 16.4 4.9" />
      <path d="M20.3 13.3A8.4 8.4 0 0 1 16.7 19" />
      <path d="M9.6 20A8.4 8.4 0 0 1 3.8 14" />
      <path d="M4 9.5A8.4 8.4 0 0 1 4.6 8.1" />
      {/* las partículas, de tres tamaños */}
      <circle cx="19.4" cy="8.3" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="13.2" cy="20.4" r="1.25" fill="currentColor" stroke="none" />
      <circle cx="6.3" cy="5.6" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}
