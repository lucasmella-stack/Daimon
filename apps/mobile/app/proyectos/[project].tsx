import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, View } from "react-native";
import {
  formatBytes,
  JOB_STATUS_LABELS,
  ragErrorText,
  SOURCE_STATUS_LABELS,
  type ProjectSource,
  type RagProject,
  type RagSource,
  type RagStatus,
} from "@daimon/core";
import { IconChevronLeft, IconFileText, IconUpload, IconX } from "@tabler/icons-react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { projectsClient } from "../../src/bots/client";
import { AttachButton, Composer, SendKey } from "../../src/components/Composer";
import { Segmented } from "../../src/components/controls";
import { Markup } from "../../src/components/Markup";
import { ThinkingIndicator, eyeColorOf } from "../../src/components/ThinkingIndicator";
import { KeyButton, T } from "../../src/components/ui";
import { useStickToBottom } from "../../src/components/useStickToBottom";
import { useEyeStyle } from "../../src/settings/eyeStyleStore";
import { pickSource } from "../../src/projects/pickSource";
import { KIND_LABEL, studyPlaceholder } from "../../src/projects/study";
import { StudyMenu, StudyResultView } from "../../src/projects/StudyView";
import { useStudy } from "../../src/projects/useStudy";
import { colors, ICON_STROKE, radius } from "../../src/theme";
import { repeat } from "../../src/daimon/repeat";

/** Mientras indexa, cada cuánto se relee el estado. */
const POLL_MS = 3000;

interface Exchange {
  question: string;
  answer: string;
  sources: RagSource[];
  error: string | null;
  done: boolean;
}

/** RAG pregunta a los documentos; Estudio arma un resumen, un esquema o un cuestionario de uno. */
type Mode = "rag" | "study";
const MODES = [
  { value: "rag", label: "RAG" },
  { value: "study", label: "Estudio" },
] as const;

/** El chat de esta visita al proyecto: el host lo guarda con este id (letras, números, - y _). */
function newConversationId(): string {
  return `tel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Un proyecto documental desde el teléfono: sus documentos,
 * subir uno (se indexa solo, como en la PC), preguntarle y, en Estudio, armar material de uno.
 * Borrar el proyecto se hace desde la PC.
 */
export default function ProjectScreen() {
  const eyes = useEyeStyle();
  const { project: projectParam } = useLocalSearchParams<{ project: string }>();
  const projectId = String(projectParam ?? "");
  const router = useRouter();
  const [project, setProject] = useState<RagProject | null>(null);
  const [sources, setSources] = useState<ProjectSource[]>([]);
  const [status, setStatus] = useState<RagStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  /** El documento que se pidió quitar: se confirma en la misma fila. */
  const [removing, setRemoving] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const conversationId = useRef(newConversationId()).current;
  const bottom = useStickToBottom();
  const [mode, setMode] = useState<Mode>("rag");
  const [studyMenu, setStudyMenu] = useState(false);
  const study = useStudy(projectId, sources);

  const load = useCallback(async () => {
    if (!projectId) {
      setError("Falta el proyecto.");
      return;
    }
    try {
      const [info, list, rag] = await Promise.all([
        projectsClient.getProject(projectId),
        projectsClient.listSources(projectId),
        projectsClient.ragStatus(projectId),
      ]);
      setProject(info);
      setSources(list.sources);
      setStatus(rag);
      setError(null);
    } catch (cause) {
      setError(ragErrorText(cause instanceof Error ? cause.message : String(cause)));
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const job = status?.latest_job?.status;
  const indexing = job === "queued" || job === "running";
  useEffect(() => {
    if (!indexing) return;
    return repeat(load, POLL_MS);
  }, [indexing, load]);

  // Como en la PC: el documento se sube y el proyecto se vuelve a indexar solo.
  const upload = async () => {
    if (uploading) return;
    setError(null);
    try {
      const picked = await pickSource();
      if (!picked) return;
      setUploading(true);
      await projectsClient.uploadSource(projectId, picked.blob, picked.name);
      await projectsClient.index(projectId);
      await load();
    } catch (cause) {
      setError(ragErrorText(cause instanceof Error ? cause.message : String(cause)));
    } finally {
      setUploading(false);
    }
  };

  // Un documento subido cuya lectura no arrancó, o falló: sin esto el proyecto quedaba esperando para siempre.
  const [starting, setStarting] = useState(false);
  const read = async () => {
    if (starting) return;
    setStarting(true);
    setError(null);
    try {
      await projectsClient.index(projectId);
      await load();
    } catch (cause) {
      setError(ragErrorText(cause instanceof Error ? cause.message : String(cause)));
    } finally {
      setStarting(false);
    }
  };

  // Quitar es una baja lógica; después se vuelve a indexar sin él (uno que falla traba todo el proyecto).
  const remove = async (sourceId: string) => {
    setRemoving(null);
    setError(null);
    try {
      await projectsClient.deleteSource(projectId, sourceId);
      await projectsClient.index(projectId);
      await load();
    } catch (cause) {
      setError(ragErrorText(cause instanceof Error ? cause.message : String(cause)));
    }
  };

  const asking = exchanges.some((exchange) => !exchange.done);
  const canSend = draft.trim().length > 0 && !asking;
  const ask = async () => {
    if (!canSend) return;
    const question = draft.trim();
    setDraft("");
    bottom.follow();
    const index = exchanges.length;
    const update = (change: (exchange: Exchange) => Exchange) =>
      setExchanges((current) => current.map((exchange, i) => (i === index ? change(exchange) : exchange)));
    setExchanges((current) => [...current, { question, answer: "", sources: [], error: null, done: false }]);
    try {
      const result = await projectsClient.ask(
        projectId,
        question,
        (token) => update((exchange) => ({ ...exchange, answer: exchange.answer + token })),
        undefined,
        undefined,
        conversationId,
      );
      update((exchange) => ({
        ...exchange,
        sources: result.sources,
        error: result.error ? ragErrorText(result.error) : result.noResults ? "No encontré nada sobre eso en los documentos." : null,
        done: true,
      }));
    } catch (cause) {
      update((exchange) => ({ ...exchange, error: ragErrorText(cause instanceof Error ? cause.message : String(cause)), done: true }));
    }
  };

  const buildStudy = () => {
    setStudyMenu(false);
    bottom.follow();
    void study.build();
  };

  const ready = Boolean(status?.ready);
  const unread = status !== null && sources.length > 0 && !ready && !indexing && !uploading;
  return (
    <SafeAreaView style={styles.screen} edges={["top", "left", "right", "bottom"]}>
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <View style={styles.bar}>
          <KeyButton label="Volver" plain onPress={() => (router.canGoBack() ? router.back() : router.replace("/proyectos"))}>
            <IconChevronLeft size={22} color={colors.ink} strokeWidth={ICON_STROKE} />
          </KeyButton>
          <T weight="medium" numberOfLines={1} style={styles.title} accessibilityRole="header">
            {project?.name || "Proyecto"}
          </T>
          <Segmented value={mode} options={MODES} onChange={setMode} label="Preguntar o estudiar" />
        </View>

        <ScrollView
          ref={bottom.scroll}
          style={styles.flex}
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
          onScroll={bottom.onScroll}
          scrollEventThrottle={32}
          onContentSizeChange={bottom.onContentSizeChange}
        >
          {/* Los documentos, como bloques sin borde; arriba, subir uno. */}
          <View style={styles.block}>
            <View style={styles.blockHead}>
              <T weight="medium" style={{ flex: 1, fontSize: 14 }}>
                Documentos
              </T>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Subir archivo"
                accessibilityState={{ disabled: uploading }}
                disabled={uploading}
                onPress={() => void upload()}
                style={({ pressed }) => [styles.upload, (pressed || uploading) && { opacity: 0.6 }]}
              >
                {uploading ? <ActivityIndicator size="small" color={colors.ink} /> : <IconUpload size={16} color={colors.ink} strokeWidth={ICON_STROKE} />}
                <T style={{ fontSize: 13 }}>{uploading ? "Subiendo…" : "Subir archivo"}</T>
              </Pressable>
            </View>
            {status === null ? (
              // Todavía no se leyó (o no se pudo, y el error lo dice abajo): no es lo mismo que no tener documentos.
              !error && <T style={styles.muted}>Leyendo los documentos…</T>
            ) : sources.length === 0 ? (
              <T style={styles.muted}>Todavía no tiene documentos. Subí un PDF, un texto o un Markdown.</T>
            ) : (
              sources.map((source) => (
                <View key={source.id} style={styles.source}>
                  <IconFileText size={17} color={colors.inkMuted} strokeWidth={ICON_STROKE} />
                  <T numberOfLines={1} style={{ flex: 1, fontSize: 13.5 }}>
                    {source.original_name}
                  </T>
                  {removing === source.id ? (
                    <View style={styles.confirm}>
                      <T style={styles.meta}>¿Quitarlo?</T>
                      <Pressable accessibilityRole="button" onPress={() => void remove(source.id)} style={styles.confirmKey}>
                        <T style={{ fontSize: 12.5, color: colors.danger }}>Quitar</T>
                      </Pressable>
                      <Pressable accessibilityRole="button" onPress={() => setRemoving(null)} style={styles.confirmKey}>
                        <T style={{ fontSize: 12.5 }}>No</T>
                      </Pressable>
                    </View>
                  ) : (
                    <>
                      <T style={styles.meta}>
                        {formatBytes(source.size_bytes)} · {SOURCE_STATUS_LABELS[source.status] ?? source.status}
                      </T>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Quitar ${source.original_name}`}
                        hitSlop={6}
                        onPress={() => setRemoving(source.id)}
                        style={styles.removeKey}
                      >
                        <IconX size={14} color={colors.inkFaint} strokeWidth={ICON_STROKE} />
                      </Pressable>
                    </>
                  )}
                </View>
              ))
            )}
            {job && job !== "completed" && (
              <T style={[styles.muted, job === "failed" && { color: colors.danger }]}>
                {job === "failed" && status?.latest_job?.error
                  ? ragErrorText(status.latest_job.error)
                  : `Indexado: ${JOB_STATUS_LABELS[job] ?? job}`}
              </T>
            )}
            {unread && (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled: starting }}
                disabled={starting}
                onPress={() => void read()}
                style={({ pressed }) => [styles.upload, { alignSelf: "flex-start" }, (pressed || starting) && { opacity: 0.6 }]}
              >
                <T style={{ fontSize: 13 }}>{starting ? "Empezando…" : "Leer los documentos"}</T>
              </Pressable>
            )}
          </View>

          {mode === "study" && (
            <>
              {study.error && <T style={styles.error}>{study.error}</T>}
              {study.working && (
                <T accessibilityLiveRegion="polite" style={styles.muted}>
                  Armando {KIND_LABEL[study.working.kind].toLowerCase()} de «{study.working.name}»…
                </T>
              )}
              {study.results.length === 0 && !study.working && (
                <T style={styles.hint}>
                  {sources.length === 0 ? "Subí un documento para empezar a estudiar." : "Con el + elegís qué armar y de qué documento. Lo que escribas le dice en qué enfocar."}
                </T>
              )}
              {study.results.map((result, index) => (
                <StudyResultView key={`${result.document}-${result.kind}-${study.results.length - index}`} result={result} />
              ))}
            </>
          )}
          {mode === "rag" && exchanges.length === 0 && (
            <T style={styles.hint}>
              {ready
                ? "Preguntale algo a este proyecto: contesta con lo que dicen sus documentos."
                : unread
                  ? "Todavía no leyó los documentos."
                  : sources.length === 0
                    ? "Subí un documento para poder preguntarle."
                    : "Cuando termine de leer los documentos, le vas a poder preguntar."}
            </T>
          )}
          {(mode === "rag" ? exchanges : []).map((exchange, index) => (
            <View key={index} style={styles.exchange}>
              <View style={styles.userBubble}>
                <T selectable style={styles.bubbleText}>
                  {exchange.question}
                </T>
              </View>
              {exchange.answer ? <Markup text={exchange.answer} style={styles.answer} writing={!exchange.done} /> : null}
              {!exchange.done && !exchange.answer && <ThinkingIndicator eyeColor={eyeColorOf(eyes)} />}
              {exchange.error && <T style={styles.error}>{exchange.error}</T>}
              {exchange.sources.length > 0 && (
                <View style={styles.sources}>
                  <T style={styles.meta}>Fuentes</T>
                  {exchange.sources.map((source, i) => (
                    <T key={`${source.document}-${i}`} style={styles.sourceLine}>
                      {source.document}
                      {source.pages.length > 0 ? ` · páginas ${source.pages.join(", ")}` : ""}
                    </T>
                  ))}
                </View>
              )}
            </View>
          ))}
          {error && <T style={styles.error}>{error}</T>}
        </ScrollView>

        <View style={styles.dock}>
          {mode === "study" ? (
            <Composer
              draft={study.draft}
              onDraftChange={study.setDraft}
              onSubmit={buildStudy}
              placeholder={studyPlaceholder(study.kind, study.chosen?.original_name)}
              editable={Boolean(study.chosen)}
              above={
                studyMenu ? (
                  <StudyMenu kind={study.kind} onKind={study.setKind} sources={sources} sourceId={study.sourceId} onSource={study.setSourceId} />
                ) : null
              }
              leading={<AttachButton open={studyMenu} onPress={() => setStudyMenu((open) => !open)} label="Qué armar y de qué documento" />}
              actions={<SendKey disabled={!study.chosen || study.working !== null} onPress={buildStudy} />}
            />
          ) : (
            <Composer
              draft={draft}
              onDraftChange={setDraft}
              onSubmit={() => void ask()}
              placeholder={`Preguntar a ${project?.name || "este proyecto"}`}
              editable={ready}
              actions={<SendKey disabled={!canSend || !ready} onPress={() => void ask()} />}
            />
          )}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  flex: { flex: 1 },
  bar: { flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 8, paddingRight: 16, paddingVertical: 6 },
  title: { flex: 1, fontSize: 16 },
  body: { paddingHorizontal: 16, paddingBottom: 16, gap: 14 },
  // Sin borde: el relleno más claro marca el límite, como los bloques del Cerebro.
  block: { gap: 8, padding: 12, borderRadius: radius.card, backgroundColor: colors.userBubble },
  blockHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  upload: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 7, borderRadius: radius.key, backgroundColor: colors.keycap },
  source: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 },
  meta: { fontSize: 11.5, color: colors.inkFaint },
  removeKey: { width: 24, height: 24, alignItems: "center", justifyContent: "center", borderRadius: 6 },
  confirm: { flexDirection: "row", alignItems: "center", gap: 6 },
  confirmKey: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, backgroundColor: colors.keycap },
  muted: { fontSize: 12.5, lineHeight: 18, color: colors.inkMuted },
  hint: { fontSize: 13.5, lineHeight: 21, color: colors.inkMuted, textAlign: "center", paddingHorizontal: 12, paddingTop: 12 },
  exchange: { gap: 8 },
  userBubble: { alignSelf: "flex-end", maxWidth: "86%", backgroundColor: colors.userBubble, borderRadius: radius.card, paddingHorizontal: 15, paddingVertical: 11 },
  bubbleText: { fontSize: 15, lineHeight: 23, color: colors.ink },
  answer: { fontSize: 15, lineHeight: 24, color: colors.ink },
  sources: { gap: 2, paddingTop: 2 },
  sourceLine: { fontSize: 12.5, color: colors.inkMuted },
  error: { fontSize: 13, lineHeight: 19, color: colors.danger },
  dock: { paddingHorizontal: 12, paddingTop: 6, paddingBottom: 10 },
});
