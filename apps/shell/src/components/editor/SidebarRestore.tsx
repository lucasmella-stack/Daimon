import { IconLayoutSidebar, IconPlus } from '@tabler/icons-react';

/**
 * Lo que queda de la barra lateral cuando en Código se esconde entera, como en Claude Code:
 * el botón para volver a abrirla y el `+` de una sesión nueva, a la izquierda de la barra de
 * arriba. Separados del nombre de la sesión por una línea.
 */
export function SidebarRestore({ onExpand, onNewSession }: { onExpand: () => void; onNewSession?: () => void }) {
  const button =
    'flex h-7 w-8 items-center justify-center rounded-md text-ink-muted transition hover:bg-edge/60 hover:text-ink-soft';
  return (
    <div className="flex shrink-0 items-center gap-0.5 border-r border-divider pr-2">
      <button type="button" onClick={onExpand} aria-label="Mostrar la barra" title="Mostrar la barra" className={button}>
        <IconLayoutSidebar size={16} stroke={1.75} />
      </button>
      {onNewSession && (
        <button type="button" onClick={onNewSession} aria-label="Nueva sesión" title="Nueva sesión (Ctrl+N)" className={button}>
          <IconPlus size={16} stroke={1.75} />
        </button>
      )}
    </div>
  );
}
