import { useCallback, useEffect, useState } from "react";
import { IconPlugConnected, IconRefresh, IconTool } from "@tabler/icons-react";

import { LOCAL_HOST_BASE_URL } from "../../voice/endpoints.js";
import { hostHeaders } from "../../app/http.js";
import { logger } from "../../app/logger.js";
import { Spinner } from "../ui/Spinner";

interface ToolCard {
  name: string;
  description: string;
  keywords: string[];
}

/**
 * The registered tools: deterministic actions the chat can fire on a keyword.
 * Only tools whose backing service is configured exist — an empty list means
 * none are wired (e.g. iDott env vars unset), not an error.
 */
export function ToolsCard() {
  const [tools, setTools] = useState<ToolCard[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${LOCAL_HOST_BASE_URL}/v1/tools`, { headers: hostHeaders() });
      if (res.ok) setTools((await res.json()) as ToolCard[]);
    } catch (err) {
      logger.error("tools load failed:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="rounded-xl border border-edge bg-surface-raised/60 p-4">
      <div className="flex items-center justify-between">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold uppercase tracking-wider text-ink-soft">
          <IconTool size={16} className="text-amber-400" />
          Tools conectados ({tools.length})
        </h3>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="flex items-center gap-1 rounded-lg border border-edge bg-field px-2 py-1 text-xs text-ink-soft transition hover:bg-edge disabled:opacity-50"
        >
          {loading ? <Spinner size={12} /> : <IconRefresh size={12} />}
          Actualizar
        </button>
      </div>

      {tools.length === 0 ? (
        <p className="mt-3 rounded-lg border border-dashed border-edge bg-field p-3 text-center text-xs text-ink-faint">
          Sin tools configurados — el chat funciona igual; un tool aparece cuando su servicio
          (ej. iDott) tiene sus env vars puestas.
        </p>
      ) : (
        <div className="mt-3 space-y-2">
          {tools.map((t) => (
            <article key={t.name} className="rounded-lg border border-amber-500/15 bg-amber-500/5 p-3">
              <div className="flex items-center gap-2">
                <IconPlugConnected size={14} className="text-amber-400" />
                <span className="font-mono text-sm font-semibold text-amber-200">{t.name}</span>
              </div>
              <p className="mt-1 text-xs text-ink-muted">{t.description}</p>
              <p className="mt-1.5 text-2xs text-ink-faint">
                dispara con: {t.keywords.map((k) => `«${k}»`).join(" ")}
              </p>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
