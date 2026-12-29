import type { ReactNode } from "react";
import { IconLayoutSidebar, IconLayoutSidebarFilled, IconPlus } from "@tabler/icons-react";

import { HelpHint } from "../ui/HelpHint";
import { Segmented } from "../ui/Segmented";

/** RAG pregunta a los documentos; Estudio arma resumen, esquema o cuestionario de uno (como MonkeyGrab). */
export type ProjectsMode = "rag" | "study";

/** Los botones del encabezado: sólo el ícono (y el texto), sin recuadro. */
const BARE = "flex h-9 shrink-0 items-center justify-center gap-1.5 text-ink-faint transition hover:text-ink disabled:pointer-events-none disabled:opacity-40";

/**
 * El encabezado de la charla de Proyectos, con la forma del de MonkeyGrab: a la izquierda
 * el botón que muestra u oculta la columna de proyectos y de qué proyecto se habla; a la derecha
 * «Nuevo chat», y el modo (RAG o Estudio). Plegada, la columna desaparece entera: el botón para volver a abrirla queda acá.
 */
export function ProjectsHeader({
  asideOpen,
  onToggleAside,
  title,
  help,
  detail,
  onNewChat,
  canStartNew,
  mode,
  onModeChange,
}: {
  asideOpen: boolean;
  /** Sin proyectos no hay columna que plegar: el botón no aparece. */
  onToggleAside?: () => void;
  title: string;
  /** Para qué sirve la sección, detrás del «?» de al lado del título. */
  help?: string;
  detail?: ReactNode;
  /** Sin proyecto elegido no hay charla que empezar: el botón no aparece. */
  onNewChat?: () => void;
  canStartNew: boolean;
  /** Sin proyecto elegido no hay modo que elegir. */
  mode?: ProjectsMode;
  onModeChange?: (mode: ProjectsMode) => void;
}) {
  const ToggleIcon = asideOpen ? IconLayoutSidebarFilled : IconLayoutSidebar;
  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-divider px-3">
      <div className="flex min-w-0 items-center gap-3">
        {onToggleAside && (
          <button
            type="button"
            onClick={onToggleAside}
            aria-expanded={asideOpen}
            aria-label={asideOpen ? "Minimizar proyectos" : "Expandir proyectos"}
            title={asideOpen ? "Ocultar los proyectos" : "Mostrar los proyectos"}
            className={`${BARE} w-9`}
          >
            <ToggleIcon size={17} stroke={1.75} />
          </button>
        )}
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <p className="truncate text-sm font-semibold text-ink" title={title}>{title}</p>
            {help && <HelpHint label={title}>{help}</HelpHint>}
          </div>
          {detail && <p className="truncate font-mono text-2xs text-ink-faint">{detail}</p>}
        </div>
        {mode && onModeChange && (
          <Segmented
            value={mode}
            options={[
              { value: "rag", label: "Preguntar" },
              { value: "study", label: "Estudio" },
            ]}
            onChange={onModeChange}
            variant="radio"
            shape="pill"
            size="sm"
            aria-label="Modo de Proyectos"
            className="ml-2 shrink-0"
          />
        )}
      </div>
      {onNewChat && (
        <button
          type="button"
          onClick={onNewChat}
          disabled={!canStartNew}
          title="Nuevo chat en este proyecto"
          className={`${BARE} px-2 text-xs`}
        >
          <IconPlus size={14} />
          Nuevo chat
        </button>
      )}
    </header>
  );
}
