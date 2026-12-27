import { IconPlayerStopFilled } from '@tabler/icons-react';

/**
 * Detener, el mismo en toda la app: un cuadrado redondeado lleno, en el lugar de
 * enviar (a la derecha de la caja), en el chat, en Código y en el teléfono (`StopKey`). Va lleno del
 * color de los ojos que eligió la persona (`.eye-key`).
 */
export function StopButton({ label, onStop }: { label: string; onStop: () => void }) {
  return (
    <button
      type="button"
      onClick={onStop}
      data-stop-button
      title={`${label} (Esc)`}
      aria-label={label}
      className="press eye-key flex h-9 w-9 shrink-0 items-center justify-center rounded-lg hover:opacity-85"
    >
      <IconPlayerStopFilled size={14} />
    </button>
  );
}
