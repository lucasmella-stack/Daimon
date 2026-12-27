import { formatBytes } from "@daimon/core";
import { useCallback, useEffect, useState } from "react";
import { IconX } from "@tabler/icons-react";
import {
  audioCacheClear,
  audioCacheDelete,
  audioCacheList,
  audioCacheTotalSize,
  type CachedPhrase,
} from "../../voice/audioCacheStorage.js";
import { Button, FOCUS_RING, Group, Row } from "../ui/panel";
import { ConfirmButton } from "../ui/ConfirmButton";

interface AudioCachePanelProps {
  voiceId: string;
  onPregenerate: (text: string) => void;
}

const DEFAULT_PHRASES = [
  "Hola, estoy listo",
  "Entendido",
  "Dale",
  "Hasta luego",
  "Hubo un problema, intenta de nuevo",
  "Estoy pensando",
];

export function AudioCachePanel({ voiceId, onPregenerate }: AudioCachePanelProps) {
  const [entries, setEntries] = useState<CachedPhrase[]>([]);
  const [totalSize, setTotalSize] = useState(0);
  const [newPhrase, setNewPhrase] = useState("");
  const [generating, setGenerating] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const list = await audioCacheList();
    setEntries(list);
    setTotalSize(await audioCacheTotalSize());
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleAdd = () => {
    const trimmed = newPhrase.trim();
    if (!trimmed) return;
    setGenerating(trimmed);
    onPregenerate(trimmed);
    setNewPhrase("");
    // The parent will call audioCachePut after synthesis. Refresh after a delay.
    setTimeout(() => {
      void refresh();
      setGenerating(null);
    }, 8000);
  };

  const handleAddDefault = (phrase: string) => {
    setGenerating(phrase);
    onPregenerate(phrase);
    setTimeout(() => {
      void refresh();
      setGenerating(null);
    }, 8000);
  };

  const handleDelete = async (text: string) => {
    await audioCacheDelete(text, voiceId);
    await refresh();
  };

  const handleClearAll = async () => {
    await audioCacheClear();
    await refresh();
  };

  const cachedTexts = new Set(entries.map((e) => e.text));

  return (
    <Group
      label="Respuestas de Audio Pregrabadas"
      hint={
        entries.length > 0
          ? `Cache total: ${formatBytes(totalSize)} · ${entries.length} frase${entries.length !== 1 ? "s" : ""}`
          : undefined
      }
    >
      {/* Custom phrase input + quick-add default phrases */}
      <div className="px-4 py-3">
        <div className="flex items-center gap-2">
          <input
            type="text"
            aria-label="Frase personalizada"
            value={newPhrase}
            onChange={(e) => setNewPhrase(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleAdd();
            }}
            placeholder="Agregar frase personalizada..."
            className={`min-w-0 flex-1 rounded-lg bg-field px-3 py-2 text-sm text-ink placeholder:text-ink-faint ${FOCUS_RING}`}
          />
          <Button variant="primary" onClick={handleAdd} disabled={!newPhrase.trim() || !!generating}>
            Agregar
          </Button>
        </div>
        <p className="mt-3 text-xs text-ink-muted">Frases sugeridas</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {DEFAULT_PHRASES.filter((p) => !cachedTexts.has(p.toLowerCase())).map((phrase) => (
            <button
              key={phrase}
              type="button"
              disabled={generating === phrase}
              onClick={() => handleAddDefault(phrase)}
              className={`press rounded-full border border-edge bg-field px-2.5 py-1 text-xs text-ink-muted hover:text-ink disabled:opacity-50 ${FOCUS_RING}`}
            >
              {generating === phrase ? "Generando..." : `+ ${phrase}`}
            </button>
          ))}
        </div>
      </div>

      {/* Cached entries */}
      {entries.map((entry) => (
        <Row key={entry.text} title={`"${entry.text}"`} description={formatBytes(entry.sizeBytes)}>
          <ConfirmButton
            label={<span className="sr-only">{`Borrar "${entry.text}"`}</span>}
            icon={<IconX size={14} stroke={1.75} />}
            question="¿Borrar esta frase?"
            confirmLabel="Borrar"
            doneLabel="Borrada"
            onConfirm={() => void handleDelete(entry.text)}
          />
        </Row>
      ))}

      {entries.length > 0 && (
        <Row title="Limpiar cache" help="Borra todas las frases guardadas.">
          <ConfirmButton
            danger
            label="Limpiar cache"
            question="¿Borrar todas las frases?"
            confirmLabel="Limpiar"
            doneLabel="Limpiada"
            onConfirm={() => void handleClearAll()}
          />
        </Row>
      )}
    </Group>
  );
}
