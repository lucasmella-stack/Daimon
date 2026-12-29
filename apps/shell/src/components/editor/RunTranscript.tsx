import { Fragment, useState } from "react";
import { IconChevronDown, IconChevronRight, IconKey } from "@tabler/icons-react";

import { taskStatusLabel } from "../../app/taskStatus";
import { isFinished } from "../../app/runStatus";
import { readableOutput } from "../../app/teamRoles";
import { withoutKeyMarks } from "../../app/projectVault";
import { liveStepText, type RunStep } from "@daimon/core";
import type { RunTaskDetail } from "../../hooks/useAgentKernel";
import { AgentBadge } from "./AgentBadge";
import { ThinkingEyes } from "../chat/ThinkingIndicator";
import { AgentMarkdown } from "./AgentMarkdown";
import { AnswerActions } from "../chat/AnswerActions";
import { RunSteps } from "./RunSteps";

export interface RunTranscriptProps {
  /** Lo que pediste: se dibuja como tu mensaje, arriba de todo. */
  objective: string;
  tasks: RunTaskDetail[];
  /** Muestra un comando del agente en la Terminal (el Editor la tiene; el chat principal, no). */
  onOpenTerminal?: (step: RunStep) => void;
  /** Las claves que pidió la respuesta y faltan: un botón para ponerlas en la Bóveda. */
  missingKeys?: { names: readonly string[]; onOpen: () => void };
  /** Bifurcar y fijar, al pie de cada respuesta: sólo donde hay una sesión que los sostenga. */
  answerActions?: RunAnswerActions;
  /**
   * El globo del pedido. Los colores del Editor (`--ed-bubble`) sólo existen dentro del Editor: en el
   * chat el pedido quedaba sin globo, como texto suelto. Ahí va el de los mensajes.
   */
  bubble?: "editor" | "chat";
  /** La foto que iba con el pedido (data: URL), arriba del globo como en el Chat (16/12). */
  photo?: string;
  /** El pedido está en marcha: mientras ninguna tarea trabaja todavía, los ojitos dicen que se prepara. */
  live?: boolean;
}

/** Tareas que ya se pueden tomar y nadie empezó. */
const NOT_STARTED = new Set(["ready", "leased", "queued", "pending"]);

export interface RunAnswerActions {
  pinned: boolean;
  onTogglePin?: () => void;
  /** Con lo que se pidió y lo que se contestó: de ahí arranca la sesión nueva. */
  onFork?: (objective: string, answer: string) => void;
}

/**
 * La conversación de una ejecución del equipo.
 *
 * En el editor no hay un chat: lo que escribís arranca un equipo de código.
 * Lo que sí hay para leer es el objetivo y lo que dejó escrito cada agente al
 * terminar su tarea. Antes sólo se dibujaba la tarjeta de estado, así que la
 * pantalla parecía vacía aunque el trabajo estuviera hecho.
 */
export function RunTranscript({ objective, tasks, onOpenTerminal, missingKeys, answerActions, bubble = "editor", photo, live = false }: RunTranscriptProps) {
  // Con el modelo local un paso tarda minutos: algo tiene que moverse y decir qué hace, o la
  // corrida parece colgada. El reloj va una sola vez, arriba del cuadro (18/11).
  // Los pasos intermedios van plegados y lo último que se dijo, a la vista: para una
  // función de una línea se leían cinco textos enteros antes de llegar al resultado (17/11).
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const last = lastAnswerIndex(tasks);
  const toggle = (id: string) =>
    setOpened((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  // Desde que se manda hasta que alguien empieza: en el hilo, con los ojitos, y no en el cuadro de texto
  // ni como un estado suelto.
  const preparing =
    live &&
    !tasks.some((task) => task.status === "running" || task.status === "waiting_approval") &&
    (tasks.length === 0 || tasks.some((task) => NOT_STARTED.has(task.status)));
  // Con todos los lugares ocupados, el host dice detrás de cuántas espera.
  const waitingTurn = tasks.find((task) => task.status === "ready" && task.progress)?.progress?.text;
  // Una tarea que todavía no empezó no tiene nada que leer: su nombre y su estado están en el
  // badge de arriba del cuadro. Listadas acá, las que esperaban se leían dos veces
  //.
  const shown = tasks
    .map((task, index) => ({ task, index }))
    .filter(({ task }) => !((tasks.length > 1 || preparing) && !isFinished(task.status) && task.status !== "running" && !task.error && !readableOutput(task.agentId, task.output) && !task.steps?.length));
  // Con una sola en marcha la nombra el cartel de abajo; con dos a la vez el cartel no alcanza y sus
  // pasos salían pegados sin decir de quién eran.
  const runningTogether = tasks.filter((task) => task.status === "running").length > 1;
  return (
    <div className="flex w-full max-w-2xl flex-col gap-6">
      <div className="flex flex-col items-end gap-2">
        {photo && <img src={photo} alt="Foto del pedido" className="max-h-48 max-w-[60%] rounded-xl object-contain" />}
        <p
          className={
            bubble === "chat"
              ? "deck-block max-w-[82%] whitespace-pre-wrap rounded-xl px-4 py-3 text-sm leading-6 text-ink-soft"
              : "max-w-[82%] whitespace-pre-wrap rounded-xl bg-(--ed-bubble) px-3.5 py-2.5 text-sm leading-6 text-(--ed-read)"
          }
        >
          {objective}
        </p>
      </div>

      {shown.map(({ task, index }, position) => {
        const body = task.error || withoutKeyMarks(readableOutput(task.agentId, task.output));
        const foldable = Boolean(body) && !task.error && index !== last;
        const folded = foldable && !opened.has(task.id);
        return (
          <Fragment key={task.id}>
          {/* Cada fase aparte, con una divisoria: sin ella los pasos de una seguían a los de la otra
              y no se sabía dónde terminaba cada una. */}
          {position > 0 && <hr className="border-(--ed-border)" />}
          <article className="flex flex-col gap-2">
            {/* El rótulo de la tarea sólo ordena cuando hay varias: en marcha la nombra el cartel de
                abajo, salvo que haya dos a la vez, y con una sola tarea no hay nada que distinguir
                (Lucas, 22/11 y 8/12). */}
            {tasks.length > 1 && (task.status !== "running" || runningTogether) && (
            <header className="flex items-center gap-2 text-xs text-(--ed-muted)">
              {foldable ? (
                <button
                  type="button"
                  aria-expanded={!folded}
                  onClick={() => toggle(task.id)}
                  className="flex items-center gap-1 font-medium text-(--ed-text) hover:underline"
                >
                  {folded ? <IconChevronRight size={12} /> : <IconChevronDown size={12} />}
                  {task.title}
                </button>
              ) : (
                <span className="font-medium text-(--ed-text)">{task.title}</span>
              )}
              <AgentBadge agentId={task.agentId} model={task.model} output={task.output} />
              {/* En marcha no se dice: se mueven los ojitos. Terminada sin nada escrito, en qué quedó. */}
              {isFinished(task.status) && !body ? <span>{taskStatusLabel(task.status)}</span> : null}
            </header>
            )}
            {/* Una sola tarea que no dejó nada escrito ni está en marcha: se dice en qué quedó. */}
            {tasks.length === 1 && task.status !== "running" && !body && (
              <p className="text-xs text-(--ed-muted)">{taskStatusLabel(task.status)}</p>
            )}
            {/* En marcha: los ojitos y un solo renglón con lo que hace ahora; debajo se va abriendo lo
                que pensó antes de su último paso. Los ojitos son lo que se mueve. */}
            {task.status === "running" && (
              <div data-live-task className="flex flex-col gap-1.5">
                <p className="flex items-center gap-2 text-xs text-(--ed-muted)" aria-live="polite">
                  <ThinkingEyes />
                  <span className="truncate">{liveStepText(task) || taskStatusLabel(task.status)}</span>
                </p>
                {task.progress?.thought && (
                  <p
                    data-live-thought
                    className="max-h-40 overflow-y-auto whitespace-pre-wrap border-l border-(--ed-border) pl-3 text-xs leading-5 text-(--ed-muted)"
                  >
                    {task.progress.thought}
                  </p>
                )}
              </div>
            )}
            {/* Lo que fue haciendo, paso por paso; plegada la tarea, se pliega con ella. */}
            {!folded && <RunSteps steps={task.steps ?? []} taskId={task.id} live={task.status === "running"} onOpenTerminal={onOpenTerminal} />}
            {/* El error es un mensaje del sistema: va literal y en rojo, sin formato. */}
            {body && task.error && (
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-rose-400">{body}</p>
            )}
            {body && !task.error && !folded && (
              // Lo que escribe el agente es lo que se vino a leer: letra entera, un punto más grande
              // y con aire, para que no se confunda con los pasos ni con los rótulos.
              <div data-agent-answer className="text-sm leading-6 text-(--ed-text) [&_li]:my-1 [&_p]:my-2.5">
                <AgentMarkdown text={body} />
              </div>
            )}
            {missingKeys && missingKeys.names.length > 0 && index === last && (
              <button
                type="button"
                onClick={missingKeys.onOpen}
                className="keycap flex w-fit items-center gap-2 rounded-lg px-3 py-1.5 text-sm text-(--ed-text)"
              >
                <IconKey size={15} />
                Poner {missingKeys.names.join(", ")}
              </button>
            )}
            {/* Al pie de lo que contestó, como en el chat: copiar, leer en voz alta y la hora. */}
            {body && !task.error && !folded && isFinished(task.status) && (
              <AnswerActions
                text={body}
                at={task.updatedAt}
                pinned={answerActions?.pinned}
                onTogglePin={answerActions?.onTogglePin}
                onFork={answerActions?.onFork ? () => answerActions.onFork?.(objective, body) : undefined}
              />
            )}
          </article>
          </Fragment>
        );
      })}
      {preparing && (
        <p className="flex items-center gap-2 text-xs text-(--ed-muted)" aria-live="polite">
          <ThinkingEyes />
          <span>{waitingTurn ?? "preparando…"}</span>
        </p>
      )}
    </div>
  );
}

/** La última tarea que dejó algo escrito (sin error): es la respuesta y va a la vista. */
function lastAnswerIndex(tasks: RunTaskDetail[]): number {
  for (let index = tasks.length - 1; index >= 0; index -= 1) {
    const task = tasks[index]!;
    if (!task.error && readableOutput(task.agentId, task.output)) return index;
  }
  return -1;
}
