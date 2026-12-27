import { IconMicrophone } from '@tabler/icons-react';

import { ActionBtn } from '../ui/ActionBtn';

/**
 * El micrófono de dictado de los dos inputs (chat y editor): ícono suelto,
 * sin círculo lleno; en verde con un halo que sigue la voz mientras escucha.
 */
export function DictateButton({
  onClick,
  isDictating,
  title,
  level,
}: {
  onClick: () => void;
  isDictating: boolean;
  title: string;
  /** Volumen del micrófono (0 a 1): el halo crece con la voz. Sin él, pulsa parejo. */
  level?: number;
}) {
  return (
    <ActionBtn
      type="button"
      onClick={onClick}
      title={isDictating ? 'Detener dictado' : title}
      aria-label={isDictating ? 'Detener dictado' : title}
      active={isDictating}
    >
      <span className="relative flex h-5 w-5 items-center justify-center">
        {isDictating && level === undefined && (
          <span className="absolute h-8 w-8 animate-ping rounded-full bg-emerald-400/20" />
        )}
        {isDictating && level !== undefined && (
          <span
            data-mic-halo
            className="absolute h-8 w-8 rounded-full bg-emerald-400/25 transition-transform duration-100 ease-out motion-reduce:transition-none"
            style={{ transform: `scale(${(0.75 + Math.min(1, level) * 0.6).toFixed(3)})` }}
          />
        )}
        <IconMicrophone className="relative" size={19} stroke={1.75} />
      </span>
    </ActionBtn>
  );
}
