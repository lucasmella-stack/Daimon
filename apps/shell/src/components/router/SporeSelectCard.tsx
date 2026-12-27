import { useCallback, useState } from "react";
import {
  IconArrowRight,
  IconBrain,
  IconCheck,
  IconThumbDown,
  IconThumbUp,
} from "@tabler/icons-react";

import { LOCAL_HOST_BASE_URL } from "../../voice/endpoints.js";
import { jsonHostHeaders } from "../../app/http.js";
import { logger } from "../../app/logger.js";
import { Spinner } from "../ui/Spinner";
import { messageOf } from "../../app/errorText";

type SporeSelectResponse = { candidates: number } & (
  | {
      action: "inject";
      spore: string;
      domain: string;
      confidence: number;
      entropy: number;
      spore_index?: number;
    }
  | {
      action: "abstain";
      reason: "no_spores" | "high_entropy" | "low_confidence";
      entropy: number;
    }
);

const ABSTAIN_LABEL: Record<string, string> = {
  no_spores: "no hay spores registradas",
  high_entropy: "posterior plano: ningún dominio encaja (el «no sé» honesto)",
  low_confidence: "un dominio lidera pero sin confianza suficiente",
};

function pct(p: number): string {
  return `${Math.round(p * 100)}%`;
}

function Bar({ value, tone }: { value: number; tone: "emerald" | "zinc" }) {
  const fill = tone === "emerald" ? "bg-emerald-400" : "bg-zinc-400";
  return (
    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-field">
      {/* Data-driven width: the probability is a runtime value, not styling. */}
      <div
        className={`h-full w-full origin-left rounded-full transition-transform ${fill}`}
        style={{ transform: `scaleX(${Math.min(Math.max(value, 0), 1)})` }}
      />
    </div>
  );
}

/**
 * Live tester for cre-allucination: sends a request to /v1/spore/select and
 * shows the orchestrator's decision (inject vs abstain) with its calibrated
 * confidence/entropy. The thumbs feed /v1/spore/confirm so the priors learn.
 */
export function SporeSelectCard() {
  const [input, setInput] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [result, setResult] = useState<SporeSelectResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<"sent" | null>(null);

  const handleSelect = useCallback(async () => {
    if (!input.trim()) return;
    setSelecting(true);
    setResult(null);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`${LOCAL_HOST_BASE_URL}/v1/spore/select`, {
        method: "POST",
        headers: jsonHostHeaders(),
        body: JSON.stringify({ input }),
      });
      if (!res.ok) throw new Error(`select ${res.status}`);
      setResult((await res.json()) as SporeSelectResponse);
    } catch (err) {
      setError(messageOf(err, "Error de red"));
    } finally {
      setSelecting(false);
    }
  }, [input]);

  const handleConfirm = useCallback(
    async (sporeIndex: number, wasCorrect: boolean) => {
      try {
        const res = await fetch(`${LOCAL_HOST_BASE_URL}/v1/spore/confirm`, {
          method: "POST",
          headers: jsonHostHeaders(),
          body: JSON.stringify({ spore_index: sporeIndex, was_correct: wasCorrect }),
        });
        if (res.ok) setFeedback("sent");
      } catch (err) {
        logger.error("spore confirm failed:", err);
      }
    },
    [],
  );

  return (
    <div className="rounded-xl border border-edge bg-surface-raised/60 p-4">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold uppercase tracking-wider text-ink-soft">
        <IconBrain size={16} className="text-fuchsia-400" />
        Cortex de conocimiento (cre-allucination)
      </h3>
      <p className="mb-3 mt-1 text-xs text-ink-faint">
        Decide qué spore de conocimiento inyectar para un pedido — o se abstiene. Es la misma
        decisión que toma el chat en cada turno.
      </p>

      <div className="flex gap-2">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void handleSelect()}
          placeholder="Ej: cómo abro un pull request con gh"
          className="flex-1 rounded-lg bg-field px-3 py-2 text-sm text-ink placeholder:text-ink-faint transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        />
        <button
          type="button"
          onClick={() => void handleSelect()}
          disabled={selecting || !input.trim()}
          className="flex items-center gap-1.5 rounded-lg bg-fuchsia-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-fuchsia-500 disabled:opacity-50"
        >
          {selecting ? <Spinner size={16} /> : <IconArrowRight size={16} />}
          Decidir
        </button>
      </div>

      {error && (
        <p className="mt-3 rounded-lg border border-rose-500/20 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </p>
      )}

      {result && result.action === "inject" && (
        <div className="mt-3 space-y-2.5 rounded-lg border border-fuchsia-500/20 bg-fuchsia-500/10 px-3 py-3">
          <div className="flex items-baseline gap-2">
            <span className="font-semibold text-fuchsia-300">→ {result.domain}</span>
            <span className="font-mono text-xs text-ink-faint">{result.spore}</span>
            <span className="ml-auto text-xs text-ink-muted">
              {result.candidates} candidatas
            </span>
          </div>
          <div>
            <div className="flex items-baseline justify-between text-xs">
              <span className="text-ink-muted">confianza (posterior)</span>
              <span className="font-mono tabular-nums text-ink-soft">{pct(result.confidence)}</span>
            </div>
            <Bar value={result.confidence} tone="emerald" />
          </div>
          <div>
            <div className="flex items-baseline justify-between text-xs">
              <span className="text-ink-muted">entropía (incertidumbre global)</span>
              <span className="font-mono tabular-nums text-ink-soft">{pct(result.entropy)}</span>
            </div>
            <Bar value={result.entropy} tone="zinc" />
          </div>
          {result.spore_index !== undefined && feedback === null && (
            <div className="flex items-center gap-2 border-t border-edge pt-2.5">
              <span className="text-xs text-ink-faint">¿Acertó el dominio?</span>
              <button
                type="button"
                onClick={() => void handleConfirm(result.spore_index as number, true)}
                className="flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-xs text-emerald-300 transition hover:bg-emerald-500/20"
              >
                <IconThumbUp size={13} /> Sí
              </button>
              <button
                type="button"
                onClick={() => void handleConfirm(result.spore_index as number, false)}
                className="flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-xs text-rose-300 transition hover:bg-rose-500/20"
              >
                <IconThumbDown size={13} /> No
              </button>
            </div>
          )}
          {feedback === "sent" && (
            <p className="flex items-center gap-1 border-t border-edge pt-2.5 text-xs text-emerald-400">
              <IconCheck size={13} /> Aprendizaje registrado: el prior de esta spore se ajustó.
            </p>
          )}
        </div>
      )}

      {result && result.action === "abstain" && (
        <div className="mt-3 rounded-lg border border-zinc-500/20 bg-zinc-500/10 px-3 py-2.5 text-sm text-ink-soft">
          <div className="flex items-baseline gap-2">
            <span className="font-semibold">Se abstiene</span>
            <span className="ml-auto font-mono text-xs text-ink-faint">
              entropía {pct(result.entropy)}
            </span>
          </div>
          <p className="mt-1 text-xs text-ink-muted">
            {ABSTAIN_LABEL[result.reason] ?? result.reason} — responde el modelo base.
          </p>
        </div>
      )}
    </div>
  );
}
