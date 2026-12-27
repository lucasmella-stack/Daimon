import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { IconPlus, IconTerminal, IconX } from "@tabler/icons-react";

import type { PtyTerminalApi } from "../../hooks/usePtyTerminal";

interface TerminalViewProps {
  api: PtyTerminalApi;
  /** El tema elegido: al cambiar, la terminal relee sus colores. */
  theme?: string;
  /**
   * La fila del encabezado de la columna de paneles: las pestañas y el + van ahí, al lado
   * del nombre (como Claude; Lucas, 8/11: eran dos filas que repetían). `null` = la terminal está
   * oculta detrás de otro panel; sin la prop, los dibuja en su propia fila.
   */
  headerSlot?: HTMLElement | null;
  /** En el encabezado, la × de la única terminal cierra el panel, como en Claude (17/12). */
  onClosePane?: () => void;
}

/** Las terminales del editor: shells de verdad, sobre el mismo fondo que el chat. */
export function TerminalView({ api, theme, headerSlot, onClosePane }: TerminalViewProps) {
  const screenRef = useRef<HTMLDivElement | null>(null);
  const panelId = useId();
  const { attach, syncTheme } = api;
  const inHeader = headerSlot !== undefined;

  useEffect(() => {
    if (!screenRef.current) return;
    return attach(screenRef.current);
  }, [attach]);

  useEffect(() => {
    syncTheme();
  }, [syncTheme, theme]);

  const controls = (
    <>
      <div role="tablist" aria-label="Terminales" className="flex min-w-0 items-center gap-0.5 overflow-x-auto">
        {api.tabs.map((tab) => {
          const selected = tab.id === api.activeId;
          return (
            <div
              key={tab.id}
              className={
                // En el encabezado, como las pestañas de los paneles (`PaneTabs`), cada una con su ×.
                inHeader
                  ? `flex h-7 min-w-0 shrink items-center rounded-md border text-sm transition ${
                      selected
                        ? "border-divider bg-surface text-ink"
                        : "border-transparent text-ink-muted hover:bg-edge/60 hover:text-ink-soft"
                    }`
                  : `flex min-w-0 shrink items-center rounded-md ${
                      selected ? "bg-(--ed-card) text-(--ed-text)" : "text-(--ed-muted) hover:text-(--ed-text)"
                    }`
              }
            >
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={panelId}
                title={tab.folder || "Raíz de Daimon"}
                onClick={() => api.selectTab(tab.id)}
                className={
                  inHeader
                    ? "flex h-full min-w-0 items-center gap-1.5 pl-2 pr-1 font-medium focus-visible:outline-none"
                    : "max-w-40 truncate px-2 py-0.5 text-xs"
                }
              >
                {inHeader && <IconTerminal size={16} aria-hidden="true" className="shrink-0" />}
                <span className={inHeader ? "max-w-40 truncate" : undefined}>{tab.label}</span>
              </button>
              {(api.tabs.length > 1 || (inHeader && onClosePane)) && (
                <button
                  type="button"
                  aria-label={`Cerrar ${tab.label}`}
                  title={`Cerrar ${tab.label}`}
                  onClick={() => (api.tabs.length > 1 ? api.closeTab(tab.id) : onClosePane?.())}
                  className="mr-1 flex h-4 w-4 shrink-0 items-center justify-center rounded opacity-70 transition hover:opacity-100"
                >
                  <IconX size={11} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <button
        type="button"
        aria-label="Nueva terminal"
        title="Nueva terminal"
        onClick={api.addTab}
        className={`flex shrink-0 items-center justify-center rounded-md text-(--ed-muted) transition hover:text-(--ed-text) ${
          inHeader ? "h-7 w-7 hover:bg-edge/60" : "h-5 w-5"
        }`}
      >
        <IconPlus size={inHeader ? 16 : 13} />
      </button>
    </>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-(--ed-chat-bg)">
      {inHeader ? (
        headerSlot && createPortal(controls, headerSlot)
      ) : (
        <div className="flex shrink-0 items-center gap-1 border-b border-(--ed-border) px-2 py-1">{controls}</div>
      )}
      <div ref={screenRef} id={panelId} role="tabpanel" data-terminal-screen className="min-h-0 flex-1 overflow-hidden px-3 py-2" />
    </div>
  );
}
