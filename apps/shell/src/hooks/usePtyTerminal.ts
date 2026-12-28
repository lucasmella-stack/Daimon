import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { PtySession } from "../app/ptySession";

export interface TerminalTabInfo {
  id: number;
  label: string;
  /** Relativa a la raíz de Daimon; vacía, la raíz. */
  folder: string;
}

export interface PtyTerminalApi {
  /** Muestra la terminal activa adentro del elemento. Devuelve cómo sacarla sin cerrar el shell. */
  attach: (parent: HTMLElement) => () => void;
  notify: (text: string) => void;
  /** Escribe un comando en la terminal activa; con `run`, lo ejecuta. */
  type: (text: string, run: boolean) => void;
  clear: () => void;
  /** Lo marcado con el mouse en la terminal activa; vacío si no hay nada. */
  selection: () => string;
  clearSelection: () => void;
  onSelection: (listener: () => void) => () => void;
  syncTheme: () => void;
  tabs: TerminalTabInfo[];
  activeId: number;
  addTab: () => void;
  selectTab: (id: number) => void;
  /** Pone al frente la terminal que muestra ese puerto; `false` si ninguna lo nombra. */
  showPort: (port: number) => boolean;
  /** La última no se cierra: el panel siempre tiene una terminal. */
  closeTab: (id: number) => void;
}

interface TerminalTab extends TerminalTabInfo {
  session: PtySession;
}

const ROOT_LABEL = "daimon";

function tabLabel(folder: string, others: TerminalTabInfo[]): string {
  const name = folder.split("/").filter(Boolean).pop();
  const base = !name || name === "." ? ROOT_LABEL : name;
  const taken = new Set(others.map((tab) => tab.label));
  if (!taken.has(base)) return base;
  let number = 2;
  while (taken.has(`${base} ${number}`)) number += 1;
  return `${base} ${number}`;
}

function newTab(id: number, folder: string, others: TerminalTabInfo[]): TerminalTab {
  return { id, folder, label: tabLabel(folder, others), session: new PtySession() };
}

/**
 * Las terminales reales del panel. El shell se abre recién al mostrar cada una, en la carpeta del
 * proyecto; la primera sigue al proyecto hasta entonces, y después cada una se queda donde abrió.
 */
export function usePtyTerminal(folder: string): PtyTerminalApi {
  const [tabs, setTabs] = useState<TerminalTab[]>(() => [newTab(1, folder, [])]);
  const [activeId, setActiveId] = useState(1);
  const [followedFolder, setFollowedFolder] = useState(folder);
  if (folder !== followedFolder) {
    setFollowedFolder(folder);
    const first = tabs[0]!;
    if (tabs.length === 1 && !first.session.started) {
      setTabs([{ ...first, folder, label: tabLabel(folder, []) }]);
    }
  }

  const active = tabs.find((tab) => tab.id === activeId) ?? tabs[0]!;
  const { session, folder: activeFolder } = active;

  const openTabs = useRef(tabs);
  useEffect(() => {
    openTabs.current = tabs;
  }, [tabs]);
  useEffect(
    () => () => {
      for (const tab of openTabs.current) tab.session.dispose();
    },
    [],
  );

  const attach = useCallback(
    (parent: HTMLElement) => session.attach(parent, activeFolder),
    [session, activeFolder],
  );
  const addTab = () => {
    const tab = newTab(Math.max(...tabs.map((other) => other.id)) + 1, folder, tabs);
    tab.session.focus();
    setTabs([...tabs, tab]);
    setActiveId(tab.id);
  };
  const selectTab = (id: number) => {
    tabs.find((tab) => tab.id === id)?.session.focus();
    setActiveId(id);
  };
  const showPort = (port: number) => {
    // La última que lo nombró: si se arrancó de nuevo en otra pestaña, es esa.
    const found = [...tabs].reverse().find((tab) => tab.session.mentionsPort(port));
    if (found) selectTab(found.id);
    return found !== undefined;
  };
  const closeTab = (id: number) => {
    const index = tabs.findIndex((tab) => tab.id === id);
    if (index < 0 || tabs.length === 1) return;
    tabs[index]!.session.dispose();
    const rest = tabs.filter((tab) => tab.id !== id);
    if (id === active.id) selectTab(rest[Math.min(index, rest.length - 1)]!.id);
    setTabs(rest);
  };

  return useMemo(
    () => ({
      attach,
      notify: (text) => session.notify(text),
      type: (text, run) => {
        session.type(text, run);
        session.focus();
      },
      clear: () => session.clear(),
      selection: () => session.selection(),
      clearSelection: () => session.clearSelection(),
      onSelection: (listener) => session.onSelection(listener),
      syncTheme: () => session.syncTheme(),
      tabs: tabs.map(({ id, label, folder }) => ({ id, label, folder })),
      activeId: active.id,
      addTab,
      selectTab,
      showPort,
      closeTab,
    }),
    // addTab y compañía sólo leen `tabs`, `folder` y la activa.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [attach, session, tabs, active.id, folder],
  );
}
