/**
 * Cuántos avisos esperan: el número amarillo solo, sin ícono. Es la misma marca
 * en el monitorcito de adentro (lo proactivo) y en la pantallita de afuera. Se ubica quien la usa.
 */
export function NumeroAvisos({ cuantos, className = "", style, etiqueta }: {
  cuantos: number;
  className?: string;
  style?: React.CSSProperties;
  /** Para los lectores de pantalla, si la marca va sola (no dentro de un botón que ya lo dice). */
  etiqueta?: string;
}) {
  return (
    <span
      aria-label={etiqueta}
      title={etiqueta}
      style={style}
      className={`flex h-6 min-w-6 items-center justify-center rounded-full border border-amber-200/50 bg-amber-400 px-1.5 text-xs font-black text-black shadow-[0_0_16px_rgba(251,191,36,0.65)] ${className}`}
    >
      {cuantos}
    </span>
  );
}
