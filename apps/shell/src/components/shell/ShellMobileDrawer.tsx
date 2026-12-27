import { IconX } from "@tabler/icons-react";

import { ShellSidebar, type ShellSidebarProps, type ShellView } from "../ShellSidebar";

interface ShellMobileDrawerProps {
  open: boolean;
  sidebarProps: Omit<ShellSidebarProps, "onSelectView">;
  onSelectView: (view: ShellView) => void;
  onNewChat: () => void;
  onClose: () => void;
}

/** Móvil: un hamburguesa abre la barra lateral completa como cajón deslizante. */
export function ShellMobileDrawer({
  open,
  sidebarProps,
  onSelectView,
  onNewChat,
  onClose,
}: ShellMobileDrawerProps) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-40 md:hidden">
      <button
        type="button"
        aria-label="Cerrar menú"
        className="absolute inset-0 bg-black/50 backdrop-blur-sm"
        onClick={onClose}
      />
      {/* fixed => fuera del root con safe-area: el drawer se inset-ea solo. */}
      <div className="absolute inset-y-0 left-0 w-[80vw] max-w-[300px] bg-surface pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] shadow-[0_0_60px_rgba(0,0,0,0.5)]">
        <ShellSidebar
          {...sidebarProps}
          onSelectView={(view) => {
            onSelectView(view);
            onClose();
          }}
          onNewChat={() => {
            onNewChat();
            onSelectView("chat");
            onClose();
          }}
          forceExpanded
        />
        <button
          type="button"
          aria-label="Cerrar menú"
          onClick={onClose}
          className="absolute right-2 top-[calc(0.75rem+env(safe-area-inset-top))] flex h-8 w-8 items-center justify-center rounded-lg text-ink-muted transition hover:bg-edge hover:text-ink-soft"
        >
          <IconX size={18} />
        </button>
      </div>
    </div>
  );
}
