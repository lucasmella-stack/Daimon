import { useState } from "react";
import { IconX, IconCode, IconPlayerStop, IconFileText, IconTerminal2 } from "@tabler/icons-react";

import { errorText } from "../../app/errorText";
import { hostHeaders, jsonHostHeaders } from "../../app/http";
import { LOCAL_HOST_BASE_URL } from "../../voice/endpoints";
import { usePanelGoal, type PanelGoal } from "./panelGoal";

const AGENT_URL = `${LOCAL_HOST_BASE_URL}/v1/code/agent`;
const STOP_URL = `${LOCAL_HOST_BASE_URL}/v1/code/stop`;

interface Step {
  action?: string;
  thought?: string;
  path?: string;
  command?: string;
  /** Lo que va a escribir `write_file`: vuelve al host tal cual al aprobarlo. */
  content?: string;
  observation?: string;
  answer?: string;
  needs_confirm?: boolean;
  error?: string;
}

/**
 * Autonomous coding agent (H2): Daimon reads/edits the real repo + runs commands toward a
 * task. Read-only steps run freely; file writes and destructive commands pause for the
 * user's confirmation. Stop button + step cap keep it safe.
 */
export function CodeAgentPanel({ onClose, goal }: { onClose: () => void; goal?: PanelGoal }) {
  const [task, setTask] = useState("");
  const [running, setRunning] = useState(false);
  const [steps, setSteps] = useState<Step[]>([]);
  const [pendingConfirm, setPendingConfirm] = useState<Step | null>(null);

  const [failure, setFailure] = useState("");
  const [stopFailure, setStopFailure] = useState("");

  /** `approved`: los pasos hasta el que esperaba permiso; el host hace ése y sigue desde ahí. */
  const runAgent = (taskText: string, approved: Step[] = []) => {
    const t = taskText.trim();
    if (!t || running) return;
    setTask(t);
    setRunning(true);
    setPendingConfirm(null);
    setFailure("");
    setStopFailure("");
    fetch(AGENT_URL, {
      method: "POST",
      headers: jsonHostHeaders(),
      body: JSON.stringify({ task: t, max_steps: 12, approved }),
    })
      .then((r) => {
        if (!r.ok) throw new Error(`el host contestó ${r.status}`);
        return r.json();
      })
      .then((d: { steps?: Step[] }) => {
        const s = d.steps ?? [];
        setSteps(s);
        const needs = s.find((x) => x.needs_confirm);
        if (needs) setPendingConfirm(needs);
      })
      .catch((err) => {
        setFailure(approved.length > 0 ? `${errorText(err)}. Puede que la acción sí se haya hecho: miralo antes de permitirla otra vez.` : errorText(err));
        // Sin respuesta no se sabe si llegó a hacerse: queda a la vista para que la persona decida.
        setPendingConfirm(approved.at(-1) ?? null);
      })
      .finally(() => setRunning(false));
  };

  const stop = () => {
    setStopFailure("");
    fetch(STOP_URL, { method: "POST", headers: hostHeaders() })
      .then((r) => {
        if (!r.ok) throw new Error(`el host contestó ${r.status}`);
      })
      .catch((err) => setStopFailure(`No se pudo detener: ${errorText(err)}. Puede seguir trabajando.`));
  };

  // Lo que se escribe en el input del chat corre acá.
  usePanelGoal(goal, 'code', running, (text) => runAgent(text));

  const lastAnswer = [...steps].reverse().find((s) => s.answer)?.answer;

  const stepIcon = (a?: string) =>
    a === "run" ? <IconTerminal2 size={13} /> : <IconFileText size={13} />;

  return (
    <div className="flex h-full w-full min-w-0 flex-col overflow-hidden border-l border-edge bg-surface-raised">
      {/* Header */}
      <div className="flex items-center gap-2 border-b border-edge px-3 py-2">
        <span className="text-ink-faint">
          <IconCode size={15} />
        </span>
        <span className="flex-1 text-xs font-medium text-ink-soft">Daimon edita el repo</span>
        {running && (
          <button
            type="button"
            onClick={stop}
            title="Detener"
            className="flex items-center gap-1 rounded-lg bg-red-500/90 px-2 py-1 text-xs font-medium text-white transition hover:bg-red-500"
          >
            <IconPlayerStop size={13} /> Detener
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          title="Cerrar"
          className="rounded-lg p-1.5 text-ink-faint transition hover:bg-field hover:text-ink-soft"
        >
          <IconX size={14} />
        </button>
      </div>

      {/* Steps log */}
      <div className="min-h-0 flex-1 space-y-1.5 overflow-auto p-3 font-mono text-xs">
        {steps.length === 0 ? (
          <p className="text-ink-muted">Pedile una tarea de código y Daimon la ejecuta paso a paso…</p>
        ) : (
          steps.map((s, i) => (
            <div key={i} className="rounded-lg border border-edge/60 bg-field/40 px-2 py-1.5">
              <div className="flex items-center gap-1.5 text-ink-soft">
                {stepIcon(s.action)}
                <span className="font-medium">{s.action}</span>
                <span className="truncate text-ink-faint">{s.path || s.command || ""}</span>
                {s.needs_confirm && <span className="text-amber-300">· requiere confirmación</span>}
                {s.error && <span className="text-red-300">· {s.error}</span>}
              </div>
              {s.thought && <p className="mt-0.5 text-ink-muted">{s.thought}</p>}
              {s.observation && (
                <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap text-ink-faint">
                  {s.observation.slice(0, 400)}
                </pre>
              )}
            </div>
          ))
        )}
      </div>

      {/* Sensitive-action confirmation */}
      {pendingConfirm && (
        <div className="border-t border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs text-amber-100">
          Daimon quiere <b>{pendingConfirm.action}</b> {pendingConfirm.path || pendingConfirm.command}. ¿Lo permitís?
          <div className="mt-1.5 flex gap-2">
            <button
              type="button"
              onClick={() => runAgent(task, steps)}
              className="rounded-lg bg-amber-500/90 px-2.5 py-1 font-medium text-white transition hover:bg-amber-500"
            >
              Permitir y seguir
            </button>
            <button
              type="button"
              onClick={() => setPendingConfirm(null)}
              className="rounded-lg border border-edge px-2.5 py-1 text-ink-soft transition hover:bg-field"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {/* Lo que se le pide se escribe en el input del chat; acá queda el estado. */}
      <div className="border-t border-edge px-3 py-2" role="status">
        {failure && (
          <p role="alert" className="text-xs text-red-300">
            No pude trabajar en el repo: {failure}
          </p>
        )}
        {stopFailure && (
          <p role="alert" className="text-xs text-red-300">
            {stopFailure}
          </p>
        )}
        {running ? (
          <p className="text-xs text-ink-muted">Trabajando…</p>
        ) : (
          lastAnswer && <p className="text-xs leading-relaxed text-ink-muted">{lastAnswer}</p>
        )}
        <p className="mt-1 text-2xs text-ink-faint">
          Lee y corre tests solo; editar archivos o comandos destructivos piden tu OK.
        </p>
      </div>
    </div>
  );
}
