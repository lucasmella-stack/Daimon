import { useCallback, useEffect, useState } from "react";
import {
  IconAlertTriangle,
  IconArrowRight,
  IconCheck,
  IconCpu,
  IconMinus,
  IconPlayerPlay,
  IconRefresh,
  IconRoute,
  IconX,
} from "@tabler/icons-react";

import { LOCAL_HOST_BASE_URL } from "../voice/endpoints.js";
import { hostHeaders, jsonHostHeaders } from "../app/http.js";
import { logger } from "../app/logger.js";
import { AbCompareCard } from "./router/AbCompareCard.js";
import { SporeSelectCard } from "./router/SporeSelectCard.js";
import { ToolsCard } from "./router/ToolsCard.js";
import { Switch } from "./ui/Switch";
import { Spinner } from "./ui/Spinner";
import { messageOf } from "../app/errorText";

interface ProceduralSpore {
  name: string;
  domain: string;
  version: string;
  visibility: string;
  trie_path: string;
  needs_neural: boolean;
}

type RouteOutcome =
  | { outcome: "resolved"; spore: string; path: string[] }
  | { outcome: "needs_model"; node_path: string; options: [string, string]; path_so_far: string[] }
  | { outcome: "no_match" };

interface NodeChoice {
  node_path: string;
  label: string;
  confidence: number;
  deterministic: boolean;
}

type BayesResponse = {
  model_accuracy: number;
} & (
  | { outcome: "resolved"; spore: string; choices: NodeChoice[]; path_confidence: number }
  | { outcome: "deferred"; node_path: string; options: [string, string]; choices_so_far: NodeChoice[]; confidence: number }
  | { outcome: "no_match" }
);

type StepStatus = "passed" | "failed" | "skipped";

interface StepOutcome {
  exit_code: number | null;
  stdout: string;
  stderr: string;
}

interface StepResult {
  label: string;
  status: StepStatus;
  outcome: StepOutcome | null;
  error: string | null;
}

interface SopRun {
  sop: string;
  status: "completed" | "aborted";
  steps: StepResult[];
}

export function RouterPanel() {
  const [spores, setSpores] = useState<ProceduralSpore[]>([]);
  const [loading, setLoading] = useState(false);

  const [routeInput, setRouteInput] = useState("");
  const [routing, setRouting] = useState(false);
  const [routeResult, setRouteResult] = useState<RouteOutcome | null>(null);
  const [bayesResult, setBayesResult] = useState<BayesResponse | null>(null);
  const [bayesMode, setBayesMode] = useState(true);

  const [pkg, setPkg] = useState("");
  const [running, setRunning] = useState(false);
  const [sopRun, setSopRun] = useState<SopRun | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  const loadSpores = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${LOCAL_HOST_BASE_URL}/v1/spores/registry`, { headers: hostHeaders() });
      if (res.ok) setSpores((await res.json()) as ProceduralSpore[]);
    } catch (err) {
      logger.error("registry load failed:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSpores();
  }, [loadSpores]);

  const handleRoute = useCallback(async () => {
    if (!routeInput.trim()) return;
    setRouting(true);
    setRouteResult(null);
    setBayesResult(null);
    try {
      const endpoint = bayesMode ? "/v1/route/bayes" : "/v1/route";
      const res = await fetch(`${LOCAL_HOST_BASE_URL}${endpoint}`, {
        method: "POST",
        headers: jsonHostHeaders(),
        body: JSON.stringify({ input: routeInput }),
      });
      if (res.ok) {
        const data = await res.json();
        if (bayesMode) setBayesResult(data as BayesResponse);
        else setRouteResult(data as RouteOutcome);
      }
    } catch (err) {
      logger.error("route failed:", err);
    } finally {
      setRouting(false);
    }
  }, [routeInput, bayesMode]);

  const handleRunGate = useCallback(async () => {
    setRunning(true);
    setSopRun(null);
    setRunError(null);
    try {
      const body = pkg.trim() ? { package: pkg.trim() } : {};
      const res = await fetch(`${LOCAL_HOST_BASE_URL}/v1/spores/rust-tooling/run`, {
        method: "POST",
        headers: jsonHostHeaders(),
        body: JSON.stringify(body),
      });
      if (res.ok) setSopRun((await res.json()) as SopRun);
      else setRunError(`Error ${res.status}: ${await res.text()}`);
    } catch (err) {
      setRunError(messageOf(err, "Error de red"));
    } finally {
      setRunning(false);
    }
  }, [pkg]);

  return (
    <div className="flex flex-1 flex-col min-h-0 space-y-5 py-3">
      <header className="flex items-center justify-between border-b border-edge pb-4">
        <div>
          <h2 className="flex items-center gap-2 text-xl font-bold tracking-tight text-ink">
            <IconRoute className="text-emerald-400" size={24} />
            Router determinístico
          </h2>
          <p className="mt-0.5 text-xs text-ink-muted">
            Capa procedural: un trie binario rutea la tarea al spore correcto y ejecuta su
            procedimiento sin gastar tokens del modelo.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadSpores()}
          disabled={loading}
          className="flex items-center gap-1.5 rounded-lg border border-edge bg-surface-raised/60 px-3 py-1.5 text-xs font-medium text-ink-soft transition hover:bg-edge disabled:opacity-50"
        >
          {loading ? <Spinner size={14} /> : <IconRefresh size={14} />}
          Actualizar
        </button>
      </header>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Available procedural spores */}
        <section className="space-y-3 lg:col-span-5">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-ink-soft">
            Spores procedurales ({spores.length})
          </h3>
          {spores.length === 0 ? (
            <p className="rounded-xl border border-dashed border-edge bg-surface-raised/20 p-6 text-center text-sm text-ink-faint">
              No se encontraron spores en el registry.
            </p>
          ) : (
            <div className="space-y-2.5">
              {spores.map((s) => (
                <article
                  key={s.name}
                  className="rounded-xl border border-edge bg-surface-raised/60 p-3.5"
                >
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-ink">{s.name}</span>
                    <span className="rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-2xs font-semibold text-emerald-300">
                      {s.visibility}
                    </span>
                    {s.needs_neural && (
                      <span className="flex items-center gap-1 rounded-full border border-indigo-500/30 bg-indigo-500/15 px-2 py-0.5 text-2xs font-semibold text-indigo-300">
                        <IconCpu size={10} /> neural
                      </span>
                    )}
                  </div>
                  <p className="mt-1.5 font-mono text-xs text-ink-faint">{s.domain}</p>
                  <p className="mt-1 flex items-center gap-1 font-mono text-xs text-ink-muted">
                    <IconRoute size={11} className="text-ink-faint" />
                    {s.trie_path.split("/").join("  →  ")}
                  </p>
                </article>
              ))}
            </div>
          )}
        </section>

        {/* Routing tester + rust-tooling gate */}
        <section className="space-y-5 lg:col-span-7">
          <SporeSelectCard />
          <ToolsCard />
          <AbCompareCard />

          <div className="rounded-xl border border-edge bg-surface-raised/60 p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-semibold uppercase tracking-wider text-ink-soft">
                Probar routing
              </h3>
              <div className="flex items-center justify-between gap-3 text-xs text-ink-muted">
                <span>Cortex bayesiano</span>
                <Switch
                  checked={bayesMode}
                  onChange={setBayesMode}
                  aria-label="Cortex bayesiano"
                />
              </div>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={routeInput}
                onChange={(e) => setRouteInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void handleRoute()}
                placeholder="Ej: corré clippy en el crate"
                className="flex-1 rounded-lg bg-field px-3 py-2 text-sm text-ink placeholder:text-ink-faint transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
              />
              <button
                type="button"
                onClick={() => void handleRoute()}
                disabled={routing || !routeInput.trim()}
                className="flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-2 text-sm font-semibold text-white transition hover:bg-emerald-400 disabled:opacity-50"
              >
                {routing ? <Spinner size={16} /> : <IconArrowRight size={16} />}
                Rutear
              </button>
            </div>
            {routeResult && <RouteResultView result={routeResult} />}
            {bayesResult && <BayesResultView result={bayesResult} />}
          </div>

          <div className="rounded-xl border border-edge bg-surface-raised/60 p-4">
            <h3 className="mb-2 text-sm font-semibold uppercase tracking-wider text-ink-soft">
              Gate rust-tooling
            </h3>
            <p className="mb-3 text-xs text-ink-faint">
              Ejecuta clippy → fmt → test → audit como SOP determinístico (sin modelo).
            </p>
            <div className="flex gap-2">
              <input
                type="text"
                value={pkg}
                onChange={(e) => setPkg(e.target.value)}
                placeholder="package (opcional, ej: daimon-cache)"
                className="flex-1 rounded-lg bg-field px-3 py-2 font-mono text-sm text-ink placeholder:text-ink-faint transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
              />
              <button
                type="button"
                onClick={() => void handleRunGate()}
                disabled={running}
                className="flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-400 disabled:opacity-50"
              >
                {running ? <Spinner size={16} /> : <IconPlayerPlay size={16} />}
                Correr
              </button>
            </div>
            {runError && (
              <div className="mt-3 flex items-start gap-2 rounded-lg border border-rose-500/20 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                <IconAlertTriangle size={14} className="mt-0.5 shrink-0" />
                <span>{runError}</span>
              </div>
            )}
            {sopRun && <SopRunView run={sopRun} />}
          </div>
        </section>
      </div>
    </div>
  );
}

function RouteResultView({ result }: { result: RouteOutcome }) {
  if (result.outcome === "resolved") {
    return (
      <div className="mt-3 rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-3 py-2.5 text-sm">
        <span className="font-semibold text-emerald-300">→ {result.spore}</span>
        <span className="ml-2 font-mono text-xs text-emerald-400/80">
          {result.path.join("  →  ")}
        </span>
      </div>
    );
  }
  if (result.outcome === "needs_model") {
    return (
      <div className="mt-3 rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-300">
        <span className="font-semibold">Necesita el modelo</span> en{" "}
        <span className="font-mono text-xs">{result.node_path}</span>: decidir entre{" "}
        <span className="font-mono text-xs">{result.options.join(" / ")}</span>
      </div>
    );
  }
  return (
    <div className="mt-3 rounded-lg border border-zinc-500/20 bg-zinc-500/10 px-3 py-2.5 text-sm text-ink-muted">
      Sin coincidencia en el trie.
    </div>
  );
}

function pct(p: number): string {
  return `${Math.round(p * 100)}%`;
}

function clamp01(p: number): number {
  return Math.min(Math.max(p, 0), 1);
}

function ChoiceBar({ choice }: { choice: NodeChoice }) {
  return (
    <div>
      <div className="flex items-baseline gap-2 text-xs">
        <span className="font-mono text-xs text-ink-faint">{choice.node_path}</span>
        <span className="font-semibold text-ink-soft">{choice.label}</span>
        <span className="ml-auto font-mono tabular-nums text-ink-soft">
          {pct(choice.confidence)}
        </span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-field">
        {/* Data-driven width: the confidence is a runtime value, not styling. */}
        <div
          className={`h-full w-full origin-left rounded-full transition-transform ${choice.deterministic ? "bg-emerald-400" : "bg-indigo-400"}`}
          style={{ transform: `scaleX(${clamp01(choice.confidence)})` }}
        />
      </div>
      <div className="mt-0.5 text-2xs text-ink-faint">
        {choice.deterministic ? "keyword (gratis)" : "modelo + prior"}
      </div>
    </div>
  );
}

function BayesResultView({ result }: { result: BayesResponse }) {
  const accuracy = pct(result.model_accuracy);

  if (result.outcome === "resolved") {
    return (
      <div className="mt-3 space-y-3 rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-3 py-3">
        <div className="flex items-baseline gap-2">
          <span className="font-semibold text-emerald-300">→ {result.spore}</span>
          <span className="ml-auto text-xs text-emerald-400/80">
            confianza de ruta <strong>{pct(result.path_confidence)}</strong>
          </span>
        </div>
        <div className="space-y-2.5">
          {result.choices.map((c, i) => (
            <ChoiceBar key={`${c.node_path}-${i}`} choice={c} />
          ))}
        </div>
        <div className="text-2xs text-ink-faint">precisión del modelo: {accuracy}</div>
      </div>
    );
  }

  if (result.outcome === "deferred") {
    return (
      <div className="mt-3 rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-300">
        <span className="font-semibold">Diferido</span> en{" "}
        <span className="font-mono text-xs">{result.node_path}</span>: confianza{" "}
        <strong>{pct(result.confidence)}</strong> bajo el umbral, entre{" "}
        <span className="font-mono text-xs">{result.options.join(" / ")}</span>
      </div>
    );
  }

  return (
    <div className="mt-3 rounded-lg border border-zinc-500/20 bg-zinc-500/10 px-3 py-2.5 text-sm text-ink-muted">
      Sin coincidencia en el trie.
    </div>
  );
}

const STEP_STYLE: Record<StepStatus, { dot: string; icon: typeof IconCheck }> = {
  passed: { dot: "text-emerald-400", icon: IconCheck },
  failed: { dot: "text-rose-400", icon: IconX },
  skipped: { dot: "text-ink-faint", icon: IconMinus },
};

function SopRunView({ run }: { run: SopRun }) {
  return (
    <div className="mt-3 space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="font-semibold text-ink-soft">{run.sop}</span>
        <span
          className={
            run.status === "completed" ? "text-emerald-400" : "text-rose-400"
          }
        >
          {run.status}
        </span>
      </div>
      {run.steps.map((step) => {
        const style = STEP_STYLE[step.status];
        const Icon = style.icon;
        const code = step.outcome?.exit_code;
        return (
          <div
            key={step.label}
            className="flex items-center gap-2 rounded-lg bg-field px-3 py-1.5 text-sm"
          >
            <Icon size={15} className={style.dot} />
            <span className="flex-1 font-mono text-ink-soft">{step.label}</span>
            <span className="font-mono text-xs text-ink-faint">
              {step.error ? step.error : code !== null && code !== undefined ? `exit ${code}` : step.status}
            </span>
          </div>
        );
      })}
    </div>
  );
}
