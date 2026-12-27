import { useCallback, useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

import { isSurfaceEnabled } from "../app/productProfile";
import type { ShellView } from "../components/ShellSidebar";

const STARTABLE_VIEWS = new Set<ShellView>([
  "chat",
  "bots",
  "projects",
  "memory",
  "editor",
  "radar",
  "house",
  "harband",
  "servers",
  "kernel",
  "router",
  "automations",
  "customize",
]);

const SHELL_VIEW_KEY = "daimon_shell_view";

// A view can only be entered if it exists AND the active product profile enables it.
function canStart(view: ShellView): boolean {
  return STARTABLE_VIEWS.has(view) && isSurfaceEnabled(view);
}

function guardActiveView(view: ShellView): ShellView {
  return canStart(view) ? view : "chat";
}

function initialShellView(): ShellView {
  const urlView = new URLSearchParams(window.location.search).get("view");
  if (urlView && canStart(urlView as ShellView)) return urlView as ShellView;
  // Otherwise restore the last view the user was on (persisted across reloads).
  try {
    const saved = localStorage.getItem(SHELL_VIEW_KEY);
    if (saved && canStart(saved as ShellView)) return saved as ShellView;
  } catch {
    /* storage unavailable */
  }
  return "chat";
}

export interface ViewRoutingApi {
  activeView: ShellView;
  setActiveView: Dispatch<SetStateAction<ShellView>>;
  handleSelectView: (view: ShellView) => void;
}

/**
 * Owns which shell view is on screen: ?view= deep links and persistence
 * across reloads.
 */
export function useViewRouting(onOpenSettings: () => void): ViewRoutingApi {
  const [activeView, setActiveViewState] = useState<ShellView>(initialShellView);

  // Expose only the guarded setter. Several orchestration hooks receive this
  // Dispatch directly, so guarding only sidebar clicks would leave a bypass.
  const setActiveView = useCallback<Dispatch<SetStateAction<ShellView>>>((next) => {
    setActiveViewState((current) => {
      const requested = typeof next === "function" ? next(current) : next;
      return guardActiveView(requested);
    });
  }, []);

  // Persist the active view so reopening returns to where the user left off.
  useEffect(() => {
    try {
      localStorage.setItem(SHELL_VIEW_KEY, activeView);
    } catch {
      /* storage unavailable */
    }
  }, [activeView]);

  // "settings" is a modal, not a view — it opens on top of whatever is active.
  const handleSelectView = useCallback((view: ShellView) => {
    if (view === "settings") {
      onOpenSettings();
      return;
    }
    setActiveView(view);
  }, [onOpenSettings, setActiveView]);

  return { activeView, setActiveView, handleSelectView };
}
