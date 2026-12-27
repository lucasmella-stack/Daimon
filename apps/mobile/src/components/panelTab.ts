import { useCallback, useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";

/** Las pestañas del panel: Chat, Editor y Cerebro. */
export type PanelTab = "chat" | "editor" | "cerebro";

const KEY = "daimon.mobile.panelTab";
const TABS: readonly PanelTab[] = ["chat", "editor", "cerebro"];

// En memoria para toda la app: abrir el panel otra vez muestra la pestaña al toque, sin esperar al
// almacenamiento (si no, se vería Chat un instante y saltaría).
let remembered: PanelTab = "chat";
let loaded = false;

/** Lo guardado, si es una pestaña conocida; si no, Chat. */
export function parsePanelTab(raw: string | null): PanelTab {
  return TABS.includes(raw as PanelTab) ? (raw as PanelTab) : "chat";
}

/**
 * La pestaña del panel, recordada: si la persona entró a una sesión desde Editor, al
 * abrir el panel otra vez sigue en Editor, también después de cerrar la app.
 */
export function usePanelTab(): [PanelTab, (tab: PanelTab) => void] {
  const [tab, setTab] = useState<PanelTab>(remembered);

  useEffect(() => {
    if (loaded) return;
    let alive = true;
    AsyncStorage.getItem(KEY)
      .then((raw) => {
        loaded = true;
        remembered = parsePanelTab(raw);
        if (alive) setTab(remembered);
      })
      .catch((cause: unknown) => console.warn("Daimon: no se pudo leer la pestaña del panel:", cause));
    return () => {
      alive = false;
    };
  }, []);

  const choose = useCallback((next: PanelTab) => {
    remembered = next;
    loaded = true;
    setTab(next);
    AsyncStorage.setItem(KEY, next).catch((cause: unknown) => console.warn("Daimon: no se pudo guardar la pestaña del panel:", cause));
  }, []);

  return [tab, choose];
}
