import { useCallback, useState } from "react";
import {
  IconArrowsLeftRight,
  IconDna,
  IconRobot,
} from "@tabler/icons-react";

import { LOCAL_HOST_BASE_URL } from "../../voice/endpoints.js";
import { jsonHostHeaders } from "../../app/http.js";
import { Spinner } from "../ui/Spinner";
import { messageOf } from "../../app/errorText";

interface AbResponse {
  routing: {
    action: string;
    spore: string | null;
    domain: string | null;
    confidence: number | null;
    entropy: number | null;
  };
  spore: { content: string; model: string };
  base: { content: string; model: string };
}

/**
 * Side-by-side: the same question answered with the routed knowledge spore and
 * with the bare base model. The visible proof of what injection buys — and the
 * judge's bench for dogfooding (see which answer is right, then feed the
 * thumbs in the cortex tester above).
 */
export function AbCompareCard() {
  const [input, setInput] = useState("");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<AbResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleCompare = useCallback(async () => {
    if (!input.trim()) return;
    setRunning(true);
    setResult(null);
    setError(null);
    try {
      const res = await fetch(`${LOCAL_HOST_BASE_URL}/v1/chat/ab`, {
        method: "POST",
        headers: jsonHostHeaders(),
        body: JSON.stringify({ messages: [{ role: "user", content: input }] }),
      });
      if (!res.ok) throw new Error(`ab ${res.status}: ${await res.text()}`);
      setResult((await res.json()) as AbResponse);
    } catch (err) {
      setError(messageOf(err, "Error de red"));
    } finally {
      setRunning(false);
    }
  }, [input]);

  return (
    <div className="rounded-xl border border-edge bg-surface-raised/60 p-4">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold uppercase tracking-wider text-ink-soft">
        <IconArrowsLeftRight size={16} className="text-cyan-400" />
        A/B: spore vs base
      </h3>
      <p className="mb-3 mt-1 text-xs text-ink-faint">
        La misma pregunta respondida con el spore que decide cre-allucination y con el modelo
        base pelado. Dos generaciones — tarda el doble.
      </p>

      <div className="flex gap-2">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void handleCompare()}
          placeholder="Ej: how do I mock a module in vitest?"
          className="flex-1 rounded-lg bg-field px-3 py-2 text-sm text-ink placeholder:text-ink-faint transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        />
        <button
          type="button"
          onClick={() => void handleCompare()}
          disabled={running || !input.trim()}
          className="flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-50"
        >
          {running ? <Spinner size={16} /> : <IconArrowsLeftRight size={16} />}
          Comparar
        </button>
      </div>

      {running && (
        <p className="mt-3 text-xs text-ink-faint">
          Generando los dos brazos en la GPU local — puede tardar un par de minutos...
        </p>
      )}

      {error && (
        <p className="mt-3 rounded-lg border border-rose-500/20 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </p>
      )}

      {result && (
        <div className="mt-3 space-y-3">
          <div className="text-xs text-ink-muted">
            routing:{" "}
            {result.routing.action === "inject" ? (
              <span className="font-semibold text-fuchsia-300">
                {result.routing.domain} ({Math.round((result.routing.confidence ?? 0) * 100)}%)
              </span>
            ) : (
              <span className="text-ink-soft">abstain — ambos brazos son el base</span>
            )}
          </div>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <article className="rounded-lg border border-fuchsia-500/20 bg-fuchsia-500/5 p-3">
              <h4 className="mb-1.5 flex items-center gap-1 text-2xs font-semibold uppercase tracking-wider text-fuchsia-300">
                <IconDna size={13} /> Con spore
              </h4>
              <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap font-mono text-xs leading-relaxed text-ink-soft">
                {result.spore.content}
              </pre>
            </article>
            <article className="rounded-lg border border-edge bg-field p-3">
              <h4 className="mb-1.5 flex items-center gap-1 text-2xs font-semibold uppercase tracking-wider text-ink-muted">
                <IconRobot size={13} /> Base
              </h4>
              <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap font-mono text-xs leading-relaxed text-ink-soft">
                {result.base.content}
              </pre>
            </article>
          </div>
        </div>
      )}
    </div>
  );
}
