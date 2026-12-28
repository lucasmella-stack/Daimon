import { useCallback, useEffect, useState } from "react";

import type { ConnectorId } from "../app/connectors";

export interface ShellChromeApi {
  /** Ajustes: un slide que sube desde abajo, no una vista más. */
  settingsOpen: boolean;
  openSettings: () => void;
  /** El complemento que pidió el `+` del editor, para marcarlo en Kernel → Conexiones. */
  connectorFocus: ConnectorId | null;
  /** Marca ese complemento; quien llama lleva la vista a Kernel → Conexiones. */
  openConnector: (id: ConnectorId | null) => void;
  /** Se deja de marcar al salir de Conexiones: la próxima visita no vuelve a saltar ahí. */
  clearConnectorFocus: () => void;
  closeSettings: () => void;
  /** Móvil: la barra lateral entera vive detrás de un botón hamburguesa. */
  drawerOpen: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
}

/** Los estados de chrome del shell: slide de ajustes y cajón móvil. */
export function useShellChrome(): ShellChromeApi {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [connectorFocus, setConnectorFocus] = useState<ConnectorId | null>(null);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);

  const openConnector = useCallback((id: ConnectorId | null) => setConnectorFocus(id), []);
  const clearConnectorFocus = useCallback(() => setConnectorFocus(null), []);
  const openDrawer = useCallback(() => setDrawerOpen(true), []);
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);

  return {
    settingsOpen,
    openSettings,
    connectorFocus,
    openConnector,
    clearConnectorFocus,
    closeSettings,
    drawerOpen,
    openDrawer,
    closeDrawer,
  };
}

export interface ShareChatPanelApi {
  open: boolean;
  openPanel: () => void;
  closePanel: () => void;
}

/**
 * El compositor de chat que se abre desde la pantallita. Al terminar de
 * compartir pantalla se cierra solo: sin sesión no tiene a qué acompañar.
 */
export function useShareChatPanel(screenShareMode: boolean): ShareChatPanelApi {
  const [open, setOpen] = useState(false);
  const openPanel = useCallback(() => setOpen(true), []);
  const closePanel = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!screenShareMode) setOpen(false);
  }, [screenShareMode]);

  return { open, openPanel, closePanel };
}
