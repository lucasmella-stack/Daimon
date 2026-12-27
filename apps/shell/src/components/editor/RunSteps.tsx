import { useRef, useState, type ReactNode } from "react";
import {
  IconChevronDown,
  IconChevronRight,
  IconFileText,
  IconFolder,
  IconPencil,
  IconSearch,
  IconTerminal2,
  IconTool,
  IconX,
} from "@tabler/icons-react";

import { runStepsSummary, type RunStep } from "@daimon/core";

import { loadTaskSteps } from "../../hooks/useAgentKernel";

interface RunStepsProps {
  steps: RunStep[];
  /** La tarea de estos pasos: con ella se pide lo que salió de cada uno, al abrirlo. */
  taskId?: string;
  /** Cómo se piden los pasos enteros; por defecto, al host. */
  loadSteps?: (taskId: string) => Promise<RunStep[]>;
  /** La tarea sigue corriendo: la lista va abierta, para ver qué hace. Terminada, plegada. */
  live: boolean;
  /** Muestra el comando y su salida en la Terminal del Editor. Sin esto no se ofrece. */
  onOpenTerminal?: (step: RunStep) => void;
}

/** Con más pasos que estos, se ven los últimos y los anteriores se piden. */
const VISIBLE = 6;

const ICONS: Record<string, ReactNode> = {
  run_command: <IconTerminal2 size={13} stroke={1.75} />,
  file_read: <IconFileText size={13} stroke={1.75} />,
  file_edit: <IconPencil size={13} stroke={1.75} />,
  file_write: <IconPencil size={13} stroke={1.75} />,
  list_dir: <IconFolder size={13} stroke={1.75} />,
  grep_search: <IconSearch size={13} stroke={1.75} />,
};

/** Letra de terminal: 12 px con renglón fijo y sin ligaduras, que es como se lee nítida una salida. */
const MONO = "font-mono text-xs leading-5 [font-variant-ligatures:none]";

// Dentro de la lista de pasos no va un recuadro: el bloque se separa por su fondo, sin borde.
const BLOCK = `max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-(--ed-bg) px-3 py-2 ${MONO} text-(--ed-read)`;

/** La primera línea de lo que devuelve `run_command` es «exit=N»: se muestra como marca, no como salida. */
function splitExit(output: string | undefined): { code: number | null; rest: string } {
  const match = /^exit=(-?\d+)(?:\n|$)/.exec(output ?? "");
  if (!match) return { code: null, rest: output ?? "" };
  return { code: Number(match[1]), rest: (output ?? "").slice(match[0].length) };
}

function hasBody(step: RunStep): boolean {
  return Boolean(step.output || step.old || step.new);
}

/** El paso tiene algo para abrir: ya lo trae, o el host avisó que hay más (`more`). */
function hasDetail(step: RunStep): boolean {
  return hasBody(step) || step.more === true;
}

/**
 * Lo que el agente fue haciendo en una tarea, paso por paso. Como en Claude: una línea por paso, y al tocarla se abre lo que salió — el
 * comando con su salida, el archivo con lo que cambió. Un comando además se puede ver en la
 * Terminal del Editor. El comando va en su bloque con el programa resaltado, y la salida debajo,
 * suelta (Lucas, 20/11, con una captura de Claude: «lo de la foto también ponéselo a Daimon»).
 * La lista no lleva recuadro: una línea a la izquierda, como lo que va pensando (22/11).
 */
export function RunSteps({ steps, taskId, loadSteps = loadTaskSteps, live, onOpenTerminal }: RunStepsProps) {
  // Lo que la persona abrió o cerró a mano gana sobre el estado de la tarea.
  const [toggled, setToggled] = useState<boolean | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set());
  // Los pasos enteros, pedidos al abrir el primero. En la corrida viaja sólo el renglón de cada
  // paso: con la salida de todos, cada consulta de una corrida viva pesaba cientos de KB.
  const [full, setFull] = useState<RunStep[]>([]);
  const [failed, setFailed] = useState(false);
  const loading = useRef(false);
  if (steps.length === 0) return null;
  const open = toggled ?? live;
  const hidden = showAll ? 0 : Math.max(0, steps.length - VISIBLE);
  const fetchFull = () => {
    if (!taskId || loading.current) return;
    loading.current = true;
    setFailed(false);
    loadSteps(taskId)
      .then(setFull)
      .catch((cause: unknown) => {
        console.warn("No se pudieron traer los pasos de la tarea:", cause);
        setFailed(true);
      })
      .finally(() => {
        loading.current = false;
      });
  };
  const toggleStep = (index: number) => {
    const opening = !expanded.has(index);
    // Falta lo que salió de este paso (nunca se pidió, o la tarea siguió y es uno nuevo).
    if (opening && steps[index]?.more && !full[index]) fetchFull();
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setToggled(!open)}
        className="flex items-center gap-1 self-start text-xs text-(--ed-muted) hover:text-(--ed-text)"
      >
        {open ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
        {runStepsSummary(steps)}
      </button>
      {open && (
        <div data-steps-list className="border-l border-(--ed-border) pl-3">
        <ol aria-label="Pasos de la tarea" className="flex flex-col">
          {hidden > 0 && (
            <li>
              <button
                type="button"
                onClick={() => setShowAll(true)}
                className="py-0.5 text-2xs text-(--ed-muted) hover:text-(--ed-text) hover:underline"
              >
                Ver los {hidden} anteriores
              </button>
            </li>
          )}
          {steps.slice(hidden).map((step, offset) => {
            const index = hidden + offset;
            return (
              <StepRow
                key={index}
                step={step.more ? (full[index] ?? step) : step}
                failed={failed}
                open={expanded.has(index)}
                onToggle={() => toggleStep(index)}
                onOpenTerminal={onOpenTerminal}
              />
            );
          })}
        </ol>
        </div>
      )}
    </div>
  );
}

function StepRow({
  step,
  failed,
  open,
  onToggle,
  onOpenTerminal,
}: {
  step: RunStep;
  /** No se pudo traer lo que salió: se dice, y al volver a abrir el paso se reintenta. */
  failed: boolean;
  open: boolean;
  onToggle: () => void;
  onOpenTerminal?: (step: RunStep) => void;
}) {
  const command = step.tool === "run_command";
  const label = (
    <>
      <span aria-hidden className={`flex w-4 shrink-0 justify-center ${step.ok ? "text-(--ed-muted)" : "text-rose-400"}`}>
        {step.ok ? (ICONS[step.tool] ?? <IconTool size={13} stroke={1.75} />) : <IconX size={13} stroke={2} />}
      </span>
      {/* El comando se lee como se escribió; lo demás, en castellano («Leí precios.py»). */}
      <span className={`min-w-0 truncate ${command ? "font-mono [font-variant-ligatures:none]" : ""}`}>
        {command && step.detail ? step.detail : step.text}
      </span>
      {!step.ok && <span className="shrink-0 text-rose-400">{command ? "terminó con error" : "no salió"}</span>}
    </>
  );
  // Los pasos son el camino, no la respuesta: van un tono más bajo que lo que escribe el agente,
  // y suben al pasar el mouse o al abrirlos.
  const row = `flex min-h-7 w-full items-center gap-2 text-left text-xs ${open ? "text-(--ed-text)" : "text-(--ed-muted)"}`;
  return (
    <li className="flex flex-col gap-1.5">
      {hasDetail(step) ? (
        <button type="button" aria-expanded={open} onClick={onToggle} className={`${row} rounded hover:text-(--ed-text)`}>
          {label}
          <span aria-hidden className="ml-auto shrink-0 text-(--ed-muted)">
            {open ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
          </span>
        </button>
      ) : (
        <div className={row}>{label}</div>
      )}
      {open && !hasBody(step) && step.more && (
        <p role="status" className="mb-1 px-1 text-2xs text-(--ed-muted)">
          {failed ? "No se pudo traer lo que salió. Cerrá y abrí el paso para reintentar." : "Trayendo lo que salió…"}
        </p>
      )}
      {open && hasBody(step) && (
        <div className="mb-2 flex flex-col gap-1.5">
          <StepDetail step={step} />
          {command && onOpenTerminal && (
            <button
              type="button"
              onClick={() => onOpenTerminal(step)}
              className="flex items-center gap-1 self-start text-2xs text-(--ed-muted) hover:text-(--ed-text) hover:underline"
            >
              <IconTerminal2 size={12} stroke={1.75} aria-hidden />
              Ver en la terminal
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function prefixed(prefix: string, value: string): string {
  return value
    .split("\n")
    .map((line) => `${prefix}${line}`)
    .join("\n");
}

/** Lo que salió del paso: la salida del comando, el cambio del archivo o el motivo del error. */
function StepDetail({ step }: { step: RunStep }) {
  if (step.tool === "run_command") {
    const { code, rest } = splitExit(step.output);
    return (
      <>
        <div className="flex items-start gap-3 rounded-lg bg-(--ed-bg) px-3 py-2">
          <pre data-step-command className={`min-w-0 flex-1 whitespace-pre-wrap break-words ${MONO} text-(--ed-text)`}>
            <span className="select-none text-(--ed-muted)">$ </span>
            <CommandLine command={step.detail ?? ""} />
          </pre>
          {code !== null && (
            <span
              data-step-exit
              title={code === 0 ? "El comando terminó bien" : `El comando terminó con el código ${code}`}
              className={`shrink-0 ${MONO} ${code === 0 ? "text-emerald-500" : "text-rose-400"}`}
            >
              {code === 0 ? "✓" : `✗ ${code}`}
            </span>
          )}
        </div>
        {rest && (
          // Sin cortar renglones: una tabla o los «=====» de pytest partidos en dos no se leen.
          <pre data-step-output className={`max-h-72 overflow-auto whitespace-pre px-3 ${MONO} text-(--ed-read)`}>
            {rest}
          </pre>
        )}
      </>
    );
  }
  if (step.old || step.new) {
    return (
      <pre className={BLOCK}>
        {step.old && <span className="text-red-500">{prefixed("- ", step.old)}</span>}
        {step.old && step.new ? "\n" : ""}
        {step.new && <span className="text-green-600">{prefixed("+ ", step.new)}</span>}
      </pre>
    );
  }
  return <pre className={BLOCK}>{step.output}</pre>;
}

/** El comando con el programa y las cadenas resaltados: alcanza para leerlo de un vistazo. */
function CommandLine({ command }: { command: string }) {
  const parts = command.split(/('[^']*'|"[^"]*")/);
  let programDone = false;
  return (
    <>
      {parts.map((part, index) => {
        if (/^['"]/.test(part)) {
          return (
            <span key={index} data-token="string" className="text-green-600">
              {part}
            </span>
          );
        }
        if (programDone) return part;
        const match = /^(\s*)(\S+)([\s\S]*)$/.exec(part);
        if (!match) return part;
        programDone = true;
        return (
          <span key={index}>
            {match[1]}
            <span data-token="program" className="text-sky-400">
              {match[2]}
            </span>
            {match[3]}
          </span>
        );
      })}
    </>
  );
}
