import React from 'react';

interface SplitHandleProps {
  onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  dragging: boolean;
  /** 'vertical' separates columns (default); 'horizontal' separates rows. */
  orientation?: 'vertical' | 'horizontal';
  className?: string;
  /**
   * La línea arranca debajo de las barras de arriba (h-10): entre el chat y los paneles la barra
   * se ve como una sola franja. Se sigue agarrando de arriba a abajo.
   */
  headerGap?: boolean;
}

/**
 * The 1px divider line itself is the drag handle — a widened invisible hit
 * area keeps it grabbable without breaking the straight-line language.
 */
export function SplitHandle({
  onPointerDown,
  dragging,
  orientation = 'vertical',
  className = '',
  headerGap = false,
}: SplitHandleProps) {
  const geometry =
    orientation === 'vertical'
      ? "w-px cursor-col-resize before:inset-y-0 before:-left-1.5 before:-right-1.5"
      : "h-px cursor-row-resize before:inset-x-0 before:-top-1.5 before:-bottom-1.5";

  const color = dragging ? 'bg-indigo-400/80' : 'bg-divider group-hover/split:bg-indigo-400/50';
  const gap = headerGap && orientation === 'vertical';

  return (
    <div
      role="separator"
      aria-orientation={orientation}
      onPointerDown={onPointerDown}
      className={`group/split relative z-10 shrink-0 transition-colors before:absolute before:content-[''] ${geometry} ${
        gap ? '' : color
      } ${className}`}
    >
      {/* Arranca en el borde de abajo de las barras (39 px), así se une con sus líneas. */}
      {gap && <span aria-hidden className={`absolute inset-x-0 bottom-0 top-[39px] transition-colors ${color}`} />}
    </div>
  );
}
