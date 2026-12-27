import { useState } from "react";
import { IconHandStop } from "@tabler/icons-react";
import type { AgentRunSummary } from "@daimon/core";
import type { AgentInputCommand } from "../../app/agentCommands.js";

import { parseUnifiedDiff, type DiffFile } from "../../app/diff";
import type { PendingApproval, RunArtifact } from "../../hooks/useAgentKernel.js";
import { FileBlock } from "./DiffPane";
import { PERMISSION_CARD, PERMISSION_PRIMARY, PERMISSION_SECONDARY } from "./permissionCard";
import { messageOf } from "../../app/errorText";

interface RunViewProps {
  run: AgentRunSummary;
  pendingApprovals: PendingApproval[];
  /** Algo que la corrida hizo distinto de lo pedido (p. ej. Manual con un CLI). */
  notice?: string | null;
  artifacts: RunArtifact[];
  /** Same contract as the `/approve`, `/diff`, `/finish` input commands. */
  onCommand: (command: AgentInputCommand) => Promise<string>;
}

function approvalTitle(approval: PendingApproval): string {
  if (approval.actionType === "plan:approve") return "Plan del equipo";
  // Manual: la pregunta dice qué va a hacer; «Paso» a secas no decía nada (19/11).
  if (approval.actionType === "step:file_edit") return "¿Dejás que edite este archivo?";
  if (approval.actionType === "step:file_write") return "¿Dejás que escriba este archivo?";
  if (approval.actionType === "step:run_command") return "¿Dejás que corra este comando?";
  if (approval.actionType.startsWith("step:")) return "¿Dejás que haga este paso?";
  if (approval.actionType === "workspace:write") return "¿Dejás que cambie archivos?";
  return approval.actionType;
}

/** El porqué, en castellano llano: el del host nombra permisos y agentes («workspace:write», «native-coder»). */
function approvalReason(approval: PendingApproval): string {
  if (approval.actionType === "workspace:write") {
    return "Trabaja en una copia aparte de tu carpeta: nada llega a tus archivos hasta que toques Integrar.";
  }
  return approval.rationale;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

const detailBox = "max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-(--ed-border) bg-(--ed-bg) p-3";

/** Lo que se está aprobando, a la vista: el plan entero, o qué cambia el paso. */
function ApprovalDetail({ approval }: { approval: PendingApproval }) {
  if (approval.actionType === "plan:approve") {
    const plan = text(approval.payload.plan);
    return <pre className={detailBox}>{plan || "El planificador no devolvió texto."}</pre>;
  }
  const args = (approval.payload.args ?? {}) as Record<string, unknown>;
  if (approval.actionType === "step:file_edit") {
    return (
      <pre className={detailBox}>
        <span className="text-red-500">{prefixLines("- ", text(args.old))}</span>
        {"\n"}
        <span className="text-green-600">{prefixLines("+ ", text(args.new))}</span>
      </pre>
    );
  }
  if (approval.actionType === "step:file_write") return <pre className={detailBox}>{text(args.content)}</pre>;
  if (approval.actionType === "step:run_command") return <pre className={detailBox}>$ {text(args.command)}</pre>;
  return null;
}

function prefixLines(prefix: string, value: string): string {
  return value.split("\n").map((line) => `${prefix}${line}`).join("\n");
}

/** The team's run, in the centre pane: what it is doing, what it needs from you, and what it left. */
const APPROVAL_BUTTON =
  "rounded-md border border-(--ed-border) px-2.5 py-1 text-xs text-(--ed-text) transition hover:bg-(--ed-card) disabled:opacity-50";

/**
 * Los pedidos de permiso de una corrida (aprobar el plan, un paso), con su
 * detalle. Va en la tarjeta del chat principal y suelto en el chat de Código,
 * que no tiene tarjeta.
 */
export function RunApprovals({
  pendingApprovals,
  busy,
  onSend,
}: {
  pendingApprovals: PendingApproval[];
  busy: boolean;
  onSend: (command: AgentInputCommand) => void;
}) {
  if (pendingApprovals.length === 0) return null;
  return (
    <ul className="flex flex-col gap-2 text-xs">
      {pendingApprovals.map((approval) => (
        // Un recuadro por pedido, como el de permisos de Claude: qué pide, lo que
        // va a hacer a la vista y abajo los botones, con el de permitir relleno.
        <li key={approval.id} className={PERMISSION_CARD}>
          <div className="flex flex-col gap-1">
            <span className="flex items-center gap-1.5 font-medium">
              <IconHandStop size={14} stroke={1.75} aria-hidden className="shrink-0 text-amber-400" />
              {approvalTitle(approval)}
            </span>
            {approvalReason(approval) && <span className="text-(--ed-muted)">{approvalReason(approval)}</span>}
          </div>
          <ApprovalDetail approval={approval} />
          <div className="flex gap-2">
            <button
              type="button"
              className={PERMISSION_PRIMARY}
              disabled={busy}
              onClick={() => onSend({ name: "approve", argument: approval.id })}
            >
              {approval.actionType === "plan:approve" ? "Aprobar plan" : "Aprobar"}
            </button>
            <button
              type="button"
              className={PERMISSION_SECONDARY}
              disabled={busy}
              onClick={() => onSend({ name: "reject", argument: approval.id })}
            >
              Rechazar
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Quien contesta leyendo el repo: el investigador de Daimon, o Claude Code o Gemini sin poder escribir. */
const ONLY_READS = new Set(["native-researcher", "claude-code-answer", "antigravity-answer"]);

/** Una consulta sólo lee el repo: no deja cambios que ver ni integrar. */
function writesCode(run: AgentRunSummary): boolean {
  return run.tasks.some((task) => !ONLY_READS.has(task.agentId));
}

/**
 * Lo que una corrida de Work necesita de vos debajo de la conversación: los permisos pendientes y,
 * si cambió código, ver el diff e integrarlo. La tarea y su estado ya están en la conversación
 * (`RunTranscript`) y la corrida se corta con el botón de detener del input: repetirlos acá eran
 * tres renglones iguales arriba del input.
 */
export function RunView({ run, pendingApprovals, notice = null, onCommand }: RunViewProps) {
  const [output, setOutput] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  // «Ver cambios»: antes salía el texto crudo de git (`## daimon/…`, ` M precios.py`) sin colores (17/11).
  const [diffFiles, setDiffFiles] = useState<DiffFile[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  // Integrar va después de ver los cambios (el host pide el diff revisado); integrado, no queda nada.
  const [seen, setSeen] = useState(false);
  const [integrated, setIntegrated] = useState(false);

  const send = async (command: AgentInputCommand) => {
    setBusy(command.name);
    try {
      const text = await onCommand(command);
      // Los cambios se ven como diff, con colores; lo demás, como texto.
      const files = command.name === "diff" ? parseUnifiedDiff(text.slice(Math.max(0, text.indexOf("diff --git")))) : [];
      setDiffFiles(files);
      setOutput(files.length > 0 ? null : { tone: "info", text });
      if (command.name === "diff") setSeen(true);
      if (command.name === "finish") setIntegrated(true);
    } catch (error) {
      // Never hide a failed command: the user must see why /finish or /approve did not happen.
      setDiffFiles([]);
      setOutput({ tone: "error", text: messageOf(error) });
    } finally {
      setBusy(null);
    }
  };

  const writes = writesCode(run);
  const completed = run.status === "completed";
  if (!notice && pendingApprovals.length === 0 && !writes && !output && diffFiles.length === 0) return null;

  return (
    <section aria-label="Ejecución del equipo" className="flex w-full max-w-3xl flex-col gap-2 text-left text-sm text-(--ed-text)">
      {notice && <p className="text-xs text-(--ed-muted)">{notice}</p>}

      <RunApprovals pendingApprovals={pendingApprovals} busy={busy !== null} onSend={(command) => void send(command)} />

      {writes && !integrated && (
        <footer className="flex flex-wrap items-center gap-2">
          <button type="button" className={APPROVAL_BUTTON} disabled={busy !== null} onClick={() => void send({ name: "diff", argument: "" })}>
            Ver cambios
          </button>
          {completed && seen && (
            <button type="button" className={APPROVAL_BUTTON} disabled={busy !== null} onClick={() => void send({ name: "finish", argument: "" })}>
              Integrar
            </button>
          )}
        </footer>
      )}

      {diffFiles.length > 0 && (
        <div aria-label="Cambios" className="max-h-96 overflow-auto rounded-lg border border-(--ed-border) bg-(--ed-bg)">
          {diffFiles.map((file) => (
            <FileBlock key={file.path} file={file} />
          ))}
        </div>
      )}

      {output && (
        <pre
          className={`max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border p-3 text-xs ${
            output.tone === "error"
              ? "border-red-500/40 bg-red-500/10"
              : "border-(--ed-border) bg-(--ed-bg)"
          }`}
        >
          {output.text}
        </pre>
      )}
    </section>
  );
}
