import { useCallback, useRef, useState } from "react";
import { IconAlarm, IconCheck, IconPlayerPause, IconPlayerPlay, IconPlus, IconSparkles, IconTrash, IconX } from "@tabler/icons-react";

import { fetchBotJobs, removeBotJob, setBotJobPaused, type Bot, type BotJob } from "../../app/botsApi";
import { Popover } from "../ui/Popover";
import { BotBarButton } from "./BotBar";
import { messageOf } from "../../app/errorText";

/**
 * Lo que un bot tiene programado (pieza 4), en el escritorio: un reloj en el
 * encabezado de su charla que abre la lista, con la próxima hora de cada una para
 * pausarla o quitarla, y abajo cuántas puede correr por día. El «+» escribe una nueva
 * sin ir a la caja (el tilde o Enter la aceptan): se lo pide al bot en su charla, como en el teléfono (23/12).
 */
export function BotJobsMenu({
  bot,
  onChangeCap,
  onSchedule,
}: {
  bot: Bot;
  /** Guarda el tope del día; devuelve el motivo si el host no quiso. */
  onChangeCap: (cap: number) => Promise<string | null>;
  /** Le pide al bot, en su charla, que programe lo escrito. */
  onSchedule: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [jobs, setJobs] = useState<BotJob[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [cap, setCap] = useState(String(bot.daily_wakeups));
  /** Lo que se está escribiendo en el «+»; `null` con la caja cerrada. */
  const [draft, setDraft] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const load = useCallback(async () => {
    try {
      setJobs(await fetchBotJobs(bot.id));
      setProblem(null);
    } catch (error) {
      setProblem(messageOf(error));
    }
  }, [bot.id]);

  const toggle = () => {
    if (!open) {
      setCap(String(bot.daily_wakeups));
      setDraft(null);
      void load();
    }
    setOpen(!open);
  };

  const act = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (error) {
      setProblem(messageOf(error));
    }
    await load();
  };

  const schedule = () => {
    const text = draft?.trim();
    if (!text) return;
    setOpen(false);
    onSchedule(text);
  };

  const saveCap = async () => {
    const value = Number(cap);
    if (!Number.isInteger(value) || value < 1 || value > 1440) {
      setProblem("El tope va de 1 a 1440.");
      return;
    }
    if (value === bot.daily_wakeups) return;
    setProblem(await onChangeCap(value));
  };

  return (
    <>
      <BotBarButton
        ref={triggerRef}
        label="Programadas"
        open={open}
        onClick={toggle}
        ariaLabel="Programadas"
        icon={<IconAlarm size={14} className="opacity-70" />}
      />
      <Popover open={open} onOpenChange={setOpen} anchorRef={triggerRef} placement="bottom-end" role="dialog" aria-label="Programadas">
        <div className="w-[min(20rem,calc(100vw-1rem))] p-1">
          <div className="flex items-center justify-between pl-2 pr-1 pt-0.5">
            <p className="flex-1 text-2xs font-semibold uppercase tracking-wider text-ink-faint">Programadas</p>
            {draft?.trim() && (
              <button
                type="button"
                aria-label="Programar"
                title="Programar"
                onClick={schedule}
                className="flex h-7 w-7 items-center justify-center rounded-md text-(--color-repo-title) transition hover:bg-field"
              >
                <IconCheck size={16} stroke={2.5} />
              </button>
            )}
            <button
              type="button"
              aria-label={draft === null ? "Programar una nueva" : "Cancelar"}
              onClick={() => setDraft(draft === null ? "" : null)}
              className="flex h-7 w-7 items-center justify-center rounded-md text-ink-muted transition hover:bg-field hover:text-ink"
            >
              {draft === null ? <IconPlus size={14} /> : <IconX size={14} />}
            </button>
          </div>
          {draft !== null && (
            <div className="px-2 pb-1">
              <textarea
                autoFocus
                rows={2}
                maxLength={1000}
                aria-label="Qué programar"
                placeholder="Los lunes a las 9, revisá las invitaciones"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.shiftKey) return;
                  event.preventDefault();
                  schedule();
                }}
                className="block w-full resize-none rounded-lg bg-field px-2 py-1.5 text-xs text-ink outline-none placeholder:text-ink-faint"
              />
            </div>
          )}
          {jobs === null ? null : jobs.length === 0 ? (
            draft === null && <p className="px-2 pb-2 text-xs text-ink-muted">Nada programado.</p>
          ) : (
            <ul className="divide-y divide-edge">
              {jobs.map((job) => {
                const paused = job.status === "paused";
                const Kind = job.kind === "reminder" ? IconAlarm : IconSparkles;
                return (
                  <li key={job.id} className={`flex items-center gap-2 px-2 py-2 ${paused ? "opacity-55" : ""}`}>
                    <Kind size={15} className="shrink-0 text-ink-muted" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs text-ink-soft">{job.text}</p>
                      <p className="truncate text-2xs text-ink-faint">
                        {job.kind === "reminder" ? "Recordatorio" : "Tarea"} · {job.repeat}
                        {paused ? " · en pausa" : job.next_label ? ` · ${job.next_label}` : ""}
                      </p>
                    </div>
                    <button
                      type="button"
                      aria-label={paused ? "Reanudar" : "Pausar"}
                      onClick={() => void act(() => setBotJobPaused(bot.id, job.id, !paused))}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-muted transition hover:bg-field hover:text-ink"
                    >
                      {paused ? <IconPlayerPlay size={14} /> : <IconPlayerPause size={14} />}
                    </button>
                    <button
                      type="button"
                      aria-label="Quitar"
                      onClick={() => void act(() => removeBotJob(bot.id, job.id))}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-muted transition hover:bg-field hover:text-rose-300"
                    >
                      <IconTrash size={14} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="mt-1 flex items-center gap-2 border-t border-edge px-2 pb-1 pt-2">
            <label htmlFor={`cap-${bot.id}`} className="flex-1 text-xs text-ink-soft">
              Tope por día
              <span className="block text-2xs text-ink-faint">Los recordatorios no cuentan.</span>
            </label>
            <input
              id={`cap-${bot.id}`}
              inputMode="numeric"
              value={cap}
              onChange={(event) => setCap(event.target.value.replace(/[^0-9]/g, "").slice(0, 4))}
              onBlur={() => void saveCap()}
              onKeyDown={(event) => {
                if (event.key === "Enter") void saveCap();
              }}
              className="w-16 rounded-lg bg-field px-2 py-1 text-center text-xs text-ink outline-none"
            />
          </div>
          {problem && <p role="alert" className="px-2 pb-1 text-2xs text-rose-300">{problem}</p>}
        </div>
      </Popover>
    </>
  );
}
