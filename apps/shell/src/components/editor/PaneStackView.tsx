import React, { useRef, useState } from "react";
import { IconArrowsMaximize, IconArrowsMinimize, IconFileDiff, IconFileText, IconFolderOpen, IconGitBranch, IconKey, IconListDetails, IconTerminal, IconWorld, IconX } from "@tabler/icons-react";

import type { Rect } from "../../app/argosLayout";
import type { PaneId } from "../../app/paneStack";
import type { EditorTheme } from "../../hooks/useEditorTheme";
import { EMPTY_RUN_DIFF, type RunDiffState } from "../../hooks/useRunDiff";
import type { PtyTerminalApi } from "../../hooks/usePtyTerminal";
import type { WorkspaceFilesApi } from "../../hooks/useWorkspaceFiles";
import { BrowserPane, type BrowserPicking, type BrowserTools } from "./BrowserPane";
import { surfaceTheme } from "../../hooks/useEditorTheme";
import { DiffPane } from "./DiffPane";
import { FilesPane } from "./FilesPane";
import { FolderPane, type FolderPaneProps } from "./FolderPane";
import { GitPane, type GitPaneProps } from "./GitPane";
import { SummaryPane, type SummaryPaneProps } from "./SummaryPane";
import { VaultPane, type VaultPaneProps } from "./VaultPane";
import { TerminalView } from "./TerminalView";
import { SplitHandle } from "./SplitHandle";
import { usePaneWeights } from "../../hooks/usePaneWeights";
import { MIN_PANE_PX, shareOf } from "../../app/paneWeights";

/** Ícono + nombre por ventana, compartido entre el conmutador y cada marco. */
export const PANE_META: Record<PaneId, { label: string; icon: React.ReactNode }> = {
  summary: { label: "Resumen", icon: <IconListDetails size={16} /> },
  browser: { label: "Navegador", icon: <IconWorld size={16} /> },
  terminal: { label: "Terminal", icon: <IconTerminal size={16} /> },
  files: { label: "Editor", icon: <IconFileText size={16} /> },
  diff: { label: "Cambios", icon: <IconFileDiff size={16} /> },
  folder: { label: "Carpeta", icon: <IconFolderOpen size={16} /> },
  git: { label: "Git", icon: <IconGitBranch size={16} /> },
  vault: { label: "Bóveda", icon: <IconKey size={16} /> },
};

/**
 * Contenido de cada ventana, por `switch` exhaustivo: si se agrega un
 * `PaneId` sin sumar su caso acá, `pane satisfies never` en el `default`
 * rompe la build en vez de dejar la ventana abierta y vacía en runtime
 * (a diferencia de la cadena de `pane === "..." &&` que reemplaza, que
 * TypeScript no puede chequear contra el union completo).
 */
function renderPaneContent(
  pane: PaneId,
  deps: {
    terminal: PtyTerminalApi;
    scopedFilesApi: WorkspaceFilesApi;
    openFilePath: string | null;
    theme: EditorTheme;
    onFileSaved: (path: string) => void;
    onBackToFolder?: () => void;
    runId: string | null;
    runLive: boolean;
    onDiffReviewed?: (checksum: string) => void;
    reviewedChecksum?: string | null;
    diff: RunDiffState;
    summary: SummaryPaneProps;
    folder: FolderPaneProps;
    git: GitPaneProps;
    vault: VaultPaneProps;
    /**
     * Con pestañas: la fila del encabezado de la columna, donde el panel al frente pone sus controles
     * (`null` si está oculto). Sin pestañas, `undefined`: cada uno los dibuja adentro.
     */
    headerSlot?: HTMLElement | null;
    onBrowserEmpty: (empty: boolean) => void;
    picking?: BrowserPicking;
    browserTools?: BrowserTools;
    /** Cerrar la Terminal desde la × de su única pestaña (con pestañas en el encabezado). */
    onCloseTerminal?: () => void;
  },
): React.ReactNode {
  switch (pane) {
    case "summary":
      return <SummaryPane {...deps.summary} />;
    case "folder":
      return <FolderPane {...deps.folder} />;
    case "git":
      return <GitPane {...deps.git} />;
    case "vault":
      // Otro proyecto, otro formulario: lo escrito para uno no puede guardarse en el siguiente.
      return <VaultPane key={deps.vault.vault.workspace} {...deps.vault} />;
    case "browser":
      return <BrowserPane onEmptyChange={deps.onBrowserEmpty} headerSlot={deps.headerSlot} picking={deps.picking} tools={deps.browserTools} />;
    case "terminal":
      return (
        <TerminalView
          api={deps.terminal}
          theme={deps.theme}
          headerSlot={deps.headerSlot}
          onClosePane={deps.onCloseTerminal}
        />
      );
    case "files":
      return (
        <FilesPane
          filesApi={deps.scopedFilesApi}
          path={deps.openFilePath}
          theme={surfaceTheme(deps.theme)}
          onSaved={deps.onFileSaved}
          onBack={deps.onBackToFolder}
        />
      );
    case "diff":
      return (
        <DiffPane
          runId={deps.runId}
          live={deps.runLive}
          onReviewed={deps.onDiffReviewed}
          reviewedChecksum={deps.reviewedChecksum}
          diff={deps.diff}
        />
      );
    default:
      return pane satisfies never;
  }
}

/** El tablero del modo Argos: cada panel es una pantalla en su lugar. */
export interface PaneBoard {
  /** El lugar de cada panel a la vista; los que no están siguen montados, ocultos. */
  rects: Partial<Record<PaneId, Rect>>;
  color: string;
  /** El que ocupa todo el Editor. */
  full: PaneId | null;
  onToggleFull: (pane: PaneId) => void;
}

interface PaneStackViewProps {
  /** Con tablero manda sobre `activePane`. */
  board?: PaneBoard | null;
  /** Los elementos marcados en el Navegador para el próximo pedido. */
  picking?: BrowserPicking;
  /** Lo que el menú del Navegador hace fuera de él. */
  browserTools?: BrowserTools;
  /** Pila de ventanas abiertas, de arriba hacia abajo. */
  openPanes: PaneId[];
  /**
   * Con pestañas: sólo esta se ve, a todo el alto; las otras siguen montadas pero
   * ocultas (la terminal no pierde su sesión). Sin esto, se apilan.
   */
  activePane?: PaneId | null;
  /** Con pestañas, la fila del encabezado donde el panel al frente pone sus controles. */
  headerSlot?: HTMLElement | null;
  onClosePane: (pane: PaneId) => void;
  terminal: PtyTerminalApi;
  scopedFilesApi: WorkspaceFilesApi;
  /** Archivo que se eligió en Carpeta; lo muestra la ventana Editor. */
  openFilePath: string | null;
  theme: EditorTheme;
  onFileSaved: (path: string) => void;
  /** Del archivo abierto a la carpeta de donde salió. */
  onBackToFolder?: () => void;
  /** Ejecución activa: la ventana de Cambios lee su worktree. */
  runId?: string | null;
  /** True mientras esa ejecución sigue trabajando. */
  runLive?: boolean;
  onDiffReviewed?: (checksum: string) => void;
  reviewedChecksum?: string | null;
  /** El diff de la corrida: lo pide el panel, uno solo para Resumen y Cambios. */
  diff?: RunDiffState;
  /** Lo que muestra la ventana Resumen. */
  summary: SummaryPaneProps;
  folder: FolderPaneProps;
  git: GitPaneProps;
  vault: VaultPaneProps;
}

/**
 * Las ventanas abiertas se apilan y se reparten el alto de la columna, al
 * estilo Claude. Cada `PaneId` se monta una sola vez mientras esté en la
 * pila: agregar otra ventana no desmonta las que ya estaban (la terminal
 * conserva su sesión y el Editor su archivo abierto).
 */
export function PaneStackView({
  board = null,
  openPanes,
  activePane,
  headerSlot = null,
  onClosePane,
  terminal,
  scopedFilesApi,
  openFilePath,
  theme,
  onFileSaved,
  onBackToFolder,
  runId = null,
  runLive = false,
  onDiffReviewed,
  reviewedChecksum,
  diff = EMPTY_RUN_DIFF,
  summary,
  folder,
  git,
  vault,
  picking,
  browserTools,
}: PaneStackViewProps) {
  const column = useRef<HTMLDivElement | null>(null);
  const { weights, dragging, startDrag } = usePaneWeights(openPanes);
  const [browserEmpty, setBrowserEmpty] = useState(true);
  if (openPanes.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-center text-xs text-ink-faint">
        Elegí un panel en la barra del chat.
      </div>
    );
  }

  const deps = {
    terminal,
    scopedFilesApi,
    openFilePath,
    theme,
    onFileSaved,
    onBackToFolder,
    runId,
    runLive,
    onDiffReviewed,
    reviewedChecksum,
    diff,
    summary,
    folder,
    git,
    vault,
    onBrowserEmpty: setBrowserEmpty,
    picking,
    browserTools,
  };

  if (activePane !== undefined) {
    return (
      <div className={board ? "contents" : "flex flex-1 min-h-0 flex-col"}>
        {openPanes.map((pane) => (
          <PaneSlot
            key={pane}
            pane={pane}
            active={pane === activePane}
            headerSlot={headerSlot}
            board={board}
            onClose={() => onClosePane(pane)}
          >
            {(slot) => renderPaneContent(pane, { ...deps, headerSlot: slot, onCloseTerminal: board ? undefined : () => onClosePane(pane) })}
          </PaneSlot>
        ))}
      </div>
    );
  }

  // Con una sola ventana, sin encabezado (como Claude): el ícono resaltado arriba ya
  // dice cuál es. Con dos o más, cada una dice cuál es; y el Editor, que no tiene
  // ícono arriba, siempre lleva el suyo.
  const framed = openPanes.length > 1 || openPanes[0] === "files";
  // Cambios sin diff sólo dice "no hay cambios": ocupa lo que mide ese aviso y el alto
  // va a las ventanas que tienen algo (5/11: un bloque vacío se comía media columna).
  const diffEmpty = diff.files.length === 0 && !diff.loading && !diff.error && !runLive;
  const isCompact = (pane: PaneId) =>
    framed && openPanes.length > 1 && ((pane === "diff" && diffEmpty) || (pane === "browser" && browserEmpty));

  return (
    // Con scroll: si los mínimos de varias ventanas no entran en una columna baja, la última
    // se recortaba sin forma de verla.
    <div ref={column} className="flex flex-1 min-h-0 flex-col overflow-y-auto">
      {openPanes.map((pane, index) => (
        <React.Fragment key={pane}>
        {/* Sin manija junto a una ventana compacta: su alto no depende del peso, así que
            arrastrar no se veía y desarmaba el reparto guardado de las otras. */}
        {index > 0 && !isCompact(pane) && !isCompact(openPanes[index - 1]!) && (
          // La línea entre dos ventanas es la manija: arrastrarla reparte el
          // alto entre ellas, como las verticales reparten el ancho.
          <SplitHandle
            orientation="horizontal"
            dragging={dragging === `${openPanes[index - 1]}:${pane}`}
            onPointerDown={(e) => startDrag(e, openPanes[index - 1]!, pane, column.current)}
          />
        )}
        <PaneWindow
          pane={pane}
          framed={framed}
          // Las compactas no reparten: si entraran en la cuenta, las demás no llenaban la columna.
          weight={shareOf(weights, openPanes.filter((p) => !isCompact(p)), pane)}
          compact={isCompact(pane)}
          onClose={() => onClosePane(pane)}
        >
          {renderPaneContent(pane, {
            terminal,
            scopedFilesApi,
            openFilePath,
            theme,
            onFileSaved,
            onBackToFolder,
            runId,
            runLive,
            onDiffReviewed,
            reviewedChecksum,
            diff,
            summary,
            folder,
            git,
            vault,
            onBrowserEmpty: setBrowserEmpty,
            picking,
            browserTools,
          })}
        </PaneWindow>
        </React.Fragment>
      ))}
    </div>
  );
}

/** Los que ya se presentan con sus pestañas, ícono incluido: repetirlo adelante sobraba. */
const OWN_TITLE: readonly PaneId[] = ["terminal", "browser"];

/**
 * Un panel montado, como pestaña de la columna o como pantalla de Argos. Es el mismo elemento en los
 * dos casos: entrar o salir del modo no reinicia la Terminal ni recarga el Navegador.
 */
function PaneSlot({
  pane,
  active,
  headerSlot,
  board,
  onClose,
  children,
}: {
  pane: PaneId;
  active: boolean;
  headerSlot: HTMLElement | null;
  board: PaneBoard | null;
  onClose: () => void;
  children: (headerSlot: HTMLElement | null) => React.ReactNode;
}) {
  const [ownSlot, setOwnSlot] = useState<HTMLElement | null>(null);
  const { label, icon } = PANE_META[pane];
  const rect = board?.rects[pane];
  const full = board?.full === pane;
  // Detrás de una pantalla completa sigue dibujada, pero el Navegador nativo tiene que esconderse:
  // va encima de la app y la taparía.
  const visible = board ? Boolean(rect) && (board.full === null || full) : active;
  return (
    <div
      role="tabpanel"
      aria-label={label}
      hidden={board ? !rect : !active}
      inert={Boolean(board?.full) && !full}
      style={board && rect ? { left: rect.x, top: rect.y, width: rect.w, height: rect.h, boxShadow: full ? undefined : `0 0 0 2px ${board.color}` } : undefined}
      className={`flex min-h-0 flex-col overflow-hidden ${
        board ? `absolute bg-surface-raised ${full ? "z-20" : "argos-screen rounded-xl"}` : "flex-1"
      }`}
    >
      {board && (
        <div
          className="flex h-10 shrink-0 items-center gap-2 border-b border-divider pl-3 pr-2"
          onDoubleClick={(event) => {
            if (!(event.target as HTMLElement).closest("button, input")) board.onToggleFull(pane);
          }}
        >
          {!OWN_TITLE.includes(pane) && (
            <>
              <span aria-hidden data-pane-icon className="flex shrink-0" style={{ color: board.color }}>
                {icon}
              </span>
              <span className="min-w-0 truncate text-sm font-medium text-ink">{label}</span>
            </>
          )}
          <div ref={setOwnSlot} className="flex min-w-0 flex-1 items-center gap-1" />
          <ScreenButton label={full ? "Volver al tablero" : `Ver ${label} a pantalla completa`} onClick={() => board.onToggleFull(pane)}>
            {full ? <IconArrowsMinimize size={14} /> : <IconArrowsMaximize size={14} />}
          </ScreenButton>
          <ScreenButton label={`Cerrar ${label}`} onClick={onClose}>
            <IconX size={14} />
          </ScreenButton>
        </div>
      )}
      {children(visible ? (board ? ownSlot : headerSlot) : null)}
    </div>
  );
}

function ScreenButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-ink-faint transition hover:bg-edge hover:text-ink"
    >
      {children}
    </button>
  );
}

interface PaneWindowProps {
  pane: PaneId;
  /** Con una sola ventana no hay encabezado: el ícono resaltado arriba ya dice cuál es. */
  framed: boolean;
  /** Su parte del alto de la columna (entre todas las abiertas suman 1). */
  weight: number;
  onClose: () => void;
  /** Sin nada que mostrar: mide lo que su aviso y no reparte alto. */
  compact?: boolean;
  /** Repartir el alto con transición; no mientras se arrastra una línea. */
  children: React.ReactNode;
}

/** Marco genérico de una ventana apilada: encabezado (ícono + nombre) + contenido. */
function PaneWindow({ pane, framed, weight, compact = false, onClose, children }: PaneWindowProps) {
  const { label, icon } = PANE_META[pane];
  return (
    <div
      role="region"
      aria-label={label}
      // Con encabezado, nunca menos que el mínimo del arrastre: un peso guardado chiquito
      // dejaba la Terminal reducida a su encabezado (5/11).
      style={
        compact
          ? { flex: "0 0 auto", maxHeight: "40%" }
          : { flexGrow: weight, flexBasis: 0, minHeight: framed ? MIN_PANE_PX : undefined }
      }
      className="flex min-h-0 flex-col overflow-hidden"
    >
      {framed && (
        <div className="flex shrink-0 items-center justify-between border-b border-divider bg-field px-3 py-1.5">
          <div className="flex items-center gap-2 text-ink-muted">
            {icon}
            <span className="text-2xs font-bold uppercase tracking-wider">{label}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              aria-label={`Cerrar ${label}`}
              title={`Cerrar ${label}`}
              className="flex h-5 w-5 items-center justify-center rounded text-ink-faint transition hover:bg-edge hover:text-ink-soft"
            >
              <IconX size={13} />
            </button>
          </div>
        </div>
      )}
      {children}
    </div>
  );
}
