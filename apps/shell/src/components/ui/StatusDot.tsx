/**
 * El punto de estado de un servicio. "El color es para estados": verde
 * conectado, rojo caído, ámbar comprobando, y gris para lo que no está
 * configurado (no es una falla). El texto de al lado dice el estado: el punto
 * es decorativo para lectores de pantalla.
 */
export type DotStatus = 'up' | 'down' | 'checking' | 'off';

const DOT_CLASS: Record<DotStatus, string> = {
  up: 'bg-emerald-400',
  down: 'bg-rose-500',
  checking: 'bg-amber-400 animate-pulse',
  off: 'bg-ink-faint',
};

export function StatusDot({ status, className = 'h-2 w-2' }: { status: DotStatus; className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-status={status}
      className={`shrink-0 rounded-full ${DOT_CLASS[status]} ${className}`}
    />
  );
}
